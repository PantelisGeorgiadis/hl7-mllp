const { Hl7Message } = require('./Hl7');
const Network = require('./Network');
const Statistics = require('./Statistics');
const log = require('./log');

const AsyncEventEmitter2 = require('async-event-emitter2');
const net = require('net');

//#region Hl7MessageHandler
class Hl7MessageHandler extends Network {
  /**
   * Creates an instance of Hl7MessageHandler.
   * @class
   * @param {Socket} socket - Network socket.
   * @param {object} [opts] - Network options.
   * @param {number} [opts.connectTimeout] - Connection timeout in milliseconds.
   * @param {boolean} [opts.logMessages] - Log messages.
   */
  constructor(socket, opts) {
    super(socket, opts);

    this.on('message', (message, callback) => {
      this.onMessage(message, callback);
    });
  }

  /**
   * Message received.
   * @function
   * @param {Hl7Message} message - HL7 message object.
   * @param {function(Hl7Message): void} callback - Message acknowledge callback function.
   */
  onMessage(message, callback) {
    const error = 'onMessage method must be implemented';
    log.error(error);
    callback(Hl7Message.createAcknowledgeMessage(message, { error }));
  }
}
//#endregion

//#region Server
class Server extends AsyncEventEmitter2 {
  /**
   * Creates an instance of Server.
   * @class
   * @param {Hl7MessageHandler} handlerClass - The handling class to receive incoming HL7 messages.
   */
  constructor(handlerClass) {
    super();
    this.handler = { class: handlerClass };
    this.server = undefined;
    this.clients = [];
    this.statistics = new Statistics();
  }

  /**
   * Listens for incoming connections.
   * @function
   * @param {number} port - Remote port.
   * @param {object} [opts] - Network options.
   * @param {number} [opts.connectTimeout] - Connection timeout in milliseconds.
   * @param {boolean} [opts.logMessages] - Log messages.
   */
  listen(port, opts) {
    opts = opts || {};

    // Initialize network
    this.server = net.createServer((socket) => {
      log.info(`Client connecting from ${socket.remoteAddress}:${socket.remotePort}`);
      let client;
      try {
        client = new this.handler.class(socket, opts);
      } catch (err) {
        log.error(`Error creating client: ${err.message}`);
        socket.destroy();
        this.emit('networkError', err);
        return;
      }
      client.connected = true;
      client.on('close', () => {
        client.connected = false;
        this.statistics.addFromOtherStatistics(client.getStatistics());
        const idx = this.clients.indexOf(client);
        if (idx !== -1) {
          this.clients.splice(idx, 1);
        }
      });
      client.on('networkError', (err) => {
        socket.end();
        this.emit('networkError', err);
      });
      this.clients.push(client);

      this.clients = this.clients.filter((item) => item.connected);
    });
    this.server.on('listening', () => {
      const address = this.server.address();
      const host = typeof address === 'object' && address !== null ? address.address : '';
      const listeningPort = typeof address === 'object' && address !== null ? address.port : port;
      log.info(`MLLP server listening on ${host}:${listeningPort}`);
    });
    this.server.on('error', (err) => {
      const error = `Server error: ${err.message}`;
      log.error(error);
      this.emit('networkError', err);
    });
    this.server.listen({ port, host: opts.host, backlog: opts.backlog });
  }

  /**
   * Gets network statistics.
   * @function
   * @returns {Statistics} Network statistics.
   */
  getStatistics() {
    return this.statistics;
  }

  /**
   * Closes the server.
   * @function
   */
  close() {
    if (this.server && this.server.listening) {
      this.server.close();
    }

    // Close all live sockets
    this.clients.forEach((client) => client.socket.destroy());
    this.clients = [];
  }
}
//#endregion

//#region Exports
module.exports = { Server, Hl7MessageHandler };
//#endregion
