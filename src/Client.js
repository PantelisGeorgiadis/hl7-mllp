const { Hl7Message } = require('./Hl7');
const Network = require('./Network');
const Statistics = require('./Statistics');
const log = require('./log');

const AsyncEventEmitter2 = require('async-event-emitter2');
const net = require('net');

//#region Client
class Client extends AsyncEventEmitter2 {
  /**
   * Creates an instance of Client.
   * @class
   */
  constructor() {
    super();
    this.messages = [];
    this.statistics = new Statistics();
  }

  /**
   * Adds an HL7 message.
   * @function
   * @param {Hl7Message} message - HL7 message object.
   * @throws {Error} If message is not an instance of the Hl7Message class.
   */
  addMessage(message) {
    if (!(message instanceof Hl7Message)) {
      throw new Error(`${message.toString()} is not an instance of Hl7Message`);
    }
    // Prevent duplicates (by message control ID)
    if (this.messages.some((m) => m.getMessageControlId() === message.getMessageControlId())) {
      return;
    }
    this.messages.push(message);
  }

  /**
   * Clears all HL7 messages.
   * @function
   */
  clearMessages() {
    this.messages.length = 0;
  }

  /**
   * Sends messages to the remote host.
   * @function
   * @param {string} host - Remote host.
   * @param {number} port - Remote port.
   * @param {object} [opts] - Network options.
   * @param {number} [opts.connectTimeout] - Connection timeout in milliseconds.
   * @param {boolean} [opts.logMessages] - Log messages.
   * @throws {Error} If there are no messages to send.
   */
  send(host, port, opts) {
    opts = opts || {};

    // Check for messages
    if (this.messages.length === 0) {
      throw new Error('There are no messages to send');
    }

    // Connect
    log.info(`Connecting to ${host}:${port}`);

    const socket = net.connect({ host, port });
    const connectTimeout = opts.connectTimeout || 3 * 60 * 1000;
    let connected = false;
    const connectTimer = setTimeout(() => {
      if (!connected) {
        socket.destroy();
        this.emit(
          'networkError',
          new Error(`Connection to ${host}:${port} timed out after ${connectTimeout} ms`)
        );
      }
    }, connectTimeout);
    socket.once('connect', () => {
      connected = true;
      clearTimeout(connectTimer);
    });
    socket.once('close', () => clearTimeout(connectTimer));
    const network = new Network(socket, opts);
    network.on('connect', () => {
      this.emit('connected');
      network.sendMessages(this.messages);
    });
    network.on('done', () => {
      socket.end();
    });
    network.on('networkError', (err) => {
      socket.end();
      this.emit('networkError', err);
    });
    network.on('close', () => {
      this.statistics.addFromOtherStatistics(network.getStatistics());
      this.emit('closed');
    });
  }

  /**
   * Gets network statistics.
   * @function
   * @returns {Statistics} Network statistics.
   */
  getStatistics() {
    return this.statistics;
  }
}
//#endregion

//#region Exports
module.exports = Client;
//#endregion
