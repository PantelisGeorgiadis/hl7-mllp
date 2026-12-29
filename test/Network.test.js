const { expect } = require('chai');
const { Hl7Message, Tag } = require('./../src/Hl7');
const { Hl7MessageHandler, Server } = require('./../src/Server');
const Client = require('./../src/Client');
const Network = require('./../src/Network');
const log = require('./../src/log');
const { EventEmitter } = require('events');
const net = require('net');

class PositiveAcknowledgementHl7MessageHandler extends Hl7MessageHandler {
  onMessage(message, callback) {
    callback(Hl7Message.createAcknowledgeMessage(message));
  }
}

class ApplicationErrorAcknowledgementHl7MessageHandler extends Hl7MessageHandler {
  onMessage(message, callback) {
    callback(Hl7Message.createAcknowledgeMessage(message, { error: 'Error :-(' }));
  }
}

/**
 * Starts a server on an ephemeral port and resolves with that port.
 * @param {Server} server The server to start.
 * @returns {Promise<number>} The port the server is listening on.
 */
function listen(server) {
  return new Promise((resolve, reject) => {
    // listen() creates the underlying net.Server synchronously. The
    // 'listening' event fires asynchronously, so attaching right after is safe.
    server.listen(0);
    server.server.once('error', reject);
    server.server.once('listening', () => {
      server.server.removeListener('error', reject);
      resolve(server.server.address().port);
    });
  });
}

/**
 * Builds an ADT message with the given control id.
 * @param {string} controlId Message control id.
 * @returns {Hl7Message} The message.
 */
function adt(controlId) {
  return new Hl7Message(
    `MSH|^~\\&|SENDINGAPP|SENDINGFAC|FAC|FAC|20200101000000||ADT^A01|${controlId}|P|2.5`
  );
}

/**
 * Sends the client's queued messages and resolves when the connection closes.
 * @param {Client} client The client.
 * @param {number} port The server port.
 * @param {object} [opts] Send options.
 * @returns {Promise<void>}
 */
function sendAndClose(client, port, opts) {
  return new Promise((resolve, reject) => {
    client.on('closed', () => resolve());
    client.on('networkError', reject);
    client.send('127.0.0.1', port, opts);
  });
}

describe('Network', () => {
  before(() => {
    log.setLevel('error');
  });

  describe('Client', () => {
    it('throws when there is nothing to send', () => {
      const client = new Client();
      expect(() => client.addMessage('this is a message')).to.throw();

      const message = adt('1');
      client.addMessage(message);
      client.clearMessages();
      expect(() => client.send('127.0.0.1', 1)).to.throw('There are no messages to send');
    });

    it('sends a message and receives a positive acknowledgement', async () => {
      const server = new Server(PositiveAcknowledgementHl7MessageHandler);
      const port = await listen(server);

      const client = new Client();
      const message = adt('1');
      let ack;
      message.on('acknowledge', (m) => {
        ack = m;
      });
      client.addMessage(message);

      try {
        await sendAndClose(client, port);
        expect(ack.getMessageControlId()).to.equal('1');
        expect(ack.get(new Tag('MSA[0].1'))).to.equal('AA');
      } finally {
        server.close();
      }
    });

    it('receives an application error acknowledgement', async () => {
      const server = new Server(ApplicationErrorAcknowledgementHl7MessageHandler);
      const port = await listen(server);

      const client = new Client();
      const message = adt('2');
      let ackCode;
      message.on('acknowledge', (m) => {
        ackCode = m.get(new Tag('MSA[0].1'));
      });
      client.addMessage(message);

      try {
        await sendAndClose(client, port);
        expect(ackCode).to.equal('AE');
      } finally {
        server.close();
      }
    });

    it('tracks client and server statistics', async () => {
      const server = new Server(PositiveAcknowledgementHl7MessageHandler);
      const port = await listen(server);

      const client = new Client();
      client.addMessage(adt('3'));

      try {
        await sendAndClose(client, port);
        expect(client.getStatistics().getBytesSent()).to.be.greaterThan(0);
        expect(client.getStatistics().getBytesReceived()).to.be.greaterThan(0);
        expect(server.getStatistics().getBytesReceived()).to.be.greaterThan(0);
        expect(server.getStatistics().getBytesSent()).to.be.greaterThan(0);
      } finally {
        server.close();
      }
    });

    it('includes the message text when logMessages is enabled', async () => {
      const server = new Server(PositiveAcknowledgementHl7MessageHandler);
      const port = await listen(server);
      const lines = [];
      const originalInfo = log.info;
      log.info = (...args) => {
        lines.push(args.join(' '));
        return originalInfo.apply(log, args);
      };

      const client = new Client();
      client.addMessage(adt('4'));

      try {
        await sendAndClose(client, port, { logMessages: true });
        expect(lines.some((line) => line.includes('MSH|'))).to.equal(true);
      } finally {
        log.info = originalInfo;
        server.close();
      }
    });

    it('emits networkError when the connection is refused', async () => {
      const client = new Client();
      client.addMessage(adt('5'));

      const error = await new Promise((resolve) => {
        client.on('networkError', resolve);
        client.send('127.0.0.1', 65535);
      });

      expect(error).to.be.an('error');
    });

    it('emits networkError when the server closes the connection', async () => {
      const sockets = new Set();
      const server = net.createServer((socket) => {
        sockets.add(socket);
        socket.destroy();
      });
      const port = await new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve(server.address().port));
      });

      const client = new Client();
      client.addMessage(adt('6'));

      try {
        const error = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('networkError was not emitted')), 1000);
          client.on('networkError', (err) => {
            clearTimeout(timer);
            resolve(err);
          });
          client.send('127.0.0.1', port);
        });
        expect(error).to.be.an('error');
      } finally {
        sockets.forEach((socket) => socket.destroy());
        server.close();
      }
    });

    it('emits networkError when the handshake times out', async () => {
      const sockets = [];
      const originalConnect = net.connect;
      // A socket that never connects. A real blackhole address stays in the
      // event loop on the CI runners and the build does not finish.
      net.connect = () => {
        const socket = new EventEmitter();
        socket.destroyed = false;
        socket.writable = true;
        socket.writableEnded = false;
        socket.setTimeout = () => {};
        socket.write = () => {};
        socket.destroy = () => {
          if (socket.destroyed) {
            return socket;
          }
          socket.destroyed = true;
          socket.emit('close');
          return socket;
        };
        socket.end = () => socket.destroy();
        sockets.push(socket);
        return socket;
      };

      const client = new Client();
      client.addMessage(adt('7'));

      try {
        const error = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('connect timeout did not fire')), 1000);
          client.on('networkError', (err) => {
            if (err.message.includes('timed out after')) {
              clearTimeout(timer);
              resolve(err);
            }
          });
          client.send('127.0.0.1', 9, { connectTimeout: 50 });
        });
        expect(error.message).to.include('timed out after 50 ms');
      } finally {
        net.connect = originalConnect;
        sockets.forEach((socket) => socket.destroy());
      }
    });

    it('emits networkError when an open connection is idle past the timeout', async () => {
      const sockets = new Set();
      const server = net.createServer((socket) => {
        sockets.add(socket);
      });
      const port = await new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve(server.address().port));
      });

      const client = new Client();
      client.addMessage(adt('7b'));

      try {
        const error = await new Promise((resolve) => {
          client.on('networkError', resolve);
          client.send('127.0.0.1', port, { connectTimeout: 100 });
        });
        expect(error.message).to.include('Connection timeout');
      } finally {
        sockets.forEach((socket) => socket.destroy());
        server.close();
      }
    });

    it('prevents adding duplicate messages by control ID', () => {
      const client = new Client();
      const message = adt('8');
      client.addMessage(message);
      client.addMessage(message);
      client.addMessage(adt('8'));
      client.addMessage(adt('9'));

      expect(client.messages.map((item) => item.getMessageControlId())).to.deep.equal(['8', '9']);
    });
  });

  describe('Server', () => {
    it('can be created and closed before it listens', () => {
      const server = new Server(PositiveAcknowledgementHl7MessageHandler);
      expect(() => server.close()).to.not.throw();
    });

    it('removes a client after it disconnects', async () => {
      const server = new Server(PositiveAcknowledgementHl7MessageHandler);
      const port = await listen(server);
      const client = new Client();
      client.addMessage(adt('9'));

      try {
        await sendAndClose(client, port);
        expect(server.clients).to.have.length(0);
        expect(server.getStatistics().getBytesReceived()).to.be.greaterThan(0);
      } finally {
        server.close();
      }
    });

    it('emits networkError when binding to a port in use', async () => {
      const server1 = new Server(PositiveAcknowledgementHl7MessageHandler);
      const port = await listen(server1);
      const server2 = new Server(PositiveAcknowledgementHl7MessageHandler);

      try {
        const error = await new Promise((resolve) => {
          server2.on('networkError', resolve);
          server2.listen(port);
        });
        expect(error).to.be.an('error');
      } finally {
        server1.close();
        server2.close();
      }
    });

    it('sends an error acknowledgement for unhandled messages', async () => {
      const server = new Server(Hl7MessageHandler);
      const port = await listen(server);
      const client = new Client();
      const message = adt('10');
      let ackCode;
      message.on('acknowledge', (m) => {
        ackCode = m.get(new Tag('MSA[0].1'));
      });
      client.addMessage(message);

      try {
        await sendAndClose(client, port);
        expect(ackCode).to.equal('AE');
      } finally {
        server.close();
      }
    });
  });

  describe('send queue', () => {
    function outbound(id) {
      return new Hl7Message(`MSH|^~\\&|APP|FAC|REC|RFAC|20200101000000||ADT^A01|${id}|P|2.5`);
    }

    function fakeSocket(write) {
      const socket = new EventEmitter();
      socket.setTimeout = () => {};
      socket.write = write;
      socket.writable = true;
      socket.destroyed = false;
      socket.writableEnded = false;
      return socket;
    }

    it('continues with the next message after a failed send', () => {
      let writes = 0;
      const socket = fakeSocket(() => {
        writes += 1;
        if (writes === 1) {
          throw new Error('write failed');
        }
      });
      const network = new Network(socket);
      const failed = outbound('A');
      const next = outbound('B');
      const acknowledged = [];
      failed.on('acknowledge', () => acknowledged.push('A'));
      next.on('acknowledge', () => acknowledged.push('B'));

      network.sendMessages([failed, next]);

      const ackForA = Buffer.from(
        'MSH|^~\\&|REC|RFAC|APP|FAC|20200101000000||ACK|Z|P|2.5\rMSA|AA|A\x1c\r'
      );
      socket.emit('data', Buffer.concat([Buffer.from([0x0b]), ackForA]));

      expect(writes).to.equal(2);
      expect(acknowledged).to.deep.equal([]);
      expect(network.pending.map((message) => message.getMessageControlId())).to.deep.equal(['B']);
    });

    it('emits networkError when the socket closes with a message still pending', () => {
      const socket = fakeSocket(() => {});
      const network = new Network(socket);
      const errors = [];
      network.on('networkError', (err) => errors.push(err));

      network.sendMessages(outbound('A'));
      socket.emit('close');

      expect(errors).to.have.length(1);
      expect(errors[0].message).to.include('before the message was acknowledged');
      expect(network.pending).to.have.length(0);
    });

    it('does not write another message when the error closes the socket', () => {
      let writes = 0;
      const socket = fakeSocket(() => {
        writes += 1;
        throw new Error('write failed');
      });
      const network = new Network(socket);
      network.on('networkError', () => {
        socket.writable = false;
        socket.writableEnded = true;
      });

      network.sendMessages([outbound('A'), outbound('B')]);

      expect(writes).to.equal(1);
      expect(network.pending).to.have.length(0);
    });
  });

  describe('MLLP frames', () => {
    const frame = (id, name) =>
      `\x0bMSH|^~\\&|APP|FAC|||200001010000||ADT|${id}|D|2.2|\rPID|||||${name}|\x1c\r`;

    function receive(chunks) {
      const socket = new EventEmitter();
      socket.setTimeout = () => {};
      socket.write = () => {};
      const messages = [];
      const network = new Network(socket);
      network.on('message', (message) => {
        messages.push([message.getMessageControlId(), message.get(new Tag('PID.5'))]);
      });
      chunks.forEach((chunk) => socket.emit('data', chunk));

      return messages;
    }

    it('receives every message in a single chunk', () => {
      const messages = receive([Buffer.from(frame(1, 'DOE') + frame(2, 'ROE'))]);
      expect(messages).to.deep.equal([
        ['1', 'DOE'],
        ['2', 'ROE'],
      ]);
    });

    it('receives a message that starts in the previous message chunk', () => {
      const data = Buffer.from(frame(1, 'DOE') + frame(2, 'ROE'));
      const split = frame(1, 'DOE').length + 10;
      const messages = receive([data.subarray(0, split), data.subarray(split)]);
      expect(messages).to.deep.equal([
        ['1', 'DOE'],
        ['2', 'ROE'],
      ]);
    });

    it('receives a message with other data before it', () => {
      expect(receive([Buffer.from(`\r\n${frame(1, 'DOE')}`)])).to.deep.equal([['1', 'DOE']]);
    });

    it('receives a character that is split between two chunks', () => {
      const data = Buffer.from(frame(1, 'MÜLLER'));
      const split = data.indexOf(Buffer.from('Ü')) + 1;
      const messages = receive([data.subarray(0, split), data.subarray(split)]);
      expect(messages).to.deep.equal([['1', 'MÜLLER']]);
    });

    it('ignores data that is not an MLLP frame', () => {
      expect(receive([Buffer.from('not an MLLP frame')])).to.deep.equal([]);
    });
  });
});
