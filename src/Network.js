const { Hl7Message } = require('./Hl7');
const Statistics = require('./Statistics');
const log = require('./log');

const AsyncEventEmitter2 = require('async-event-emitter2');
const { StringDecoder } = require('string_decoder');

//#region Constants
/**
 * Vertical tab character.
 * @constant {string}
 */
const Vt = String.fromCharCode(0x0b);

/**
 * Field separator character.
 * @constant {string}
 */
const Fs = String.fromCharCode(0x1c);

/**
 * Carriage return character.
 * @constant {string}
 */
const Cr = String.fromCharCode(0x0d);
//#endregion

//#region Network
class Network extends AsyncEventEmitter2 {
  /**
   * Creates an instance of Network.
   * @class
   * @param {Socket} socket - Network socket.
   * @param {object} [opts] - Network options.
   * @param {number} [opts.connectTimeout] - Connection timeout in milliseconds.
   * @param {boolean} [opts.logMessages] - Log messages.
   */
  constructor(socket, opts) {
    super();
    this.socket = socket;
    this.messages = [];
    this.pending = [];

    opts = opts || {};
    this.connectTimeout = opts.connectTimeout || 3 * 60 * 1000;
    this.logMessages = opts.logMessages || false;
    this.connected = false;
    this.logId = socket.remoteAddress || '';
    this.statistics = new Statistics();
    // Set when error or timeout already reported the failure. A later close
    // must not emit a second networkError for the same drop.
    this._failureReported = false;

    this.socket.setTimeout(this.connectTimeout);
    this.socket.on('connect', () => {
      this.connected = true;
      this.emit('connect');
    });
    const messageProcessor = new Hl7MessageProcessor();
    messageProcessor.on('message', (hl7) => {
      this._processMessage(hl7);
    });
    this.socket.on('data', (data) => {
      messageProcessor.process(data);
      this.statistics.addBytesReceived(data.length);
    });
    this.socket.on('error', (err) => {
      this.connected = false;
      this._failureReported = true;
      const error = `${this.logId} -> Connection error: ${err.message}`;
      log.error(error);
      this.emit('networkError', new Error(error));
    });
    this.socket.on('timeout', () => {
      this.connected = false;
      this._failureReported = true;
      const error = `${this.logId} -> Connection timeout`;
      log.error(error);
      this.emit('networkError', new Error(error));
    });
    this.socket.on('close', () => {
      this.connected = false;
      // Linux can finish a destroyed peer as a clean close, with no error
      // event. Messages still waiting for an acknowledgement were not delivered.
      const outstanding = this.pending.length > 0 || this.messages.length > 0;
      this.pending.forEach((message) => message.removeAllListeners('done'));
      this.messages.forEach((message) => message.removeAllListeners('done'));
      this.pending = [];
      this.messages = [];
      log.info(`${this.logId} -> Connection closed`);
      if (outstanding && !this._failureReported) {
        const error = `${this.logId} -> Connection closed before the message was acknowledged`;
        log.error(error);
        this.emit('networkError', new Error(error));
      }
      this.emit('close');
    });
  }

  /**
   * Sends HL7 messages.
   * @function
   * @param {Hl7Message|Array<Hl7Message>} messageOrMessages - HL7 message(s) to send.
   */
  sendMessages(messageOrMessages) {
    const msgs = Array.isArray(messageOrMessages) ? messageOrMessages : [messageOrMessages];
    this.messages.push(...msgs);
    this._sendNextMessages();
  }

  /**
   * Gets network statistics.
   * @function
   * @returns {Statistics} Network statistics.
   */
  getStatistics() {
    return this.statistics;
  }

  //#region Private Methods
  /**
   * Sends messages over the network.
   * @function
   * @private
   */
  _sendNextMessages() {
    const processNextMessage = () => {
      const message = this.messages.shift();
      if (!message) {
        this.emit('done');
        return;
      }
      this.pending.push(message);
      message.once('done', () => {
        processNextMessage();
      });
      this._sendMessage(message);
    };
    processNextMessage();
  }

  /**
   * Sends HL7 message.
   * @function
   * @private
   * @param {Hl7Message} message - HL7 message object.
   */
  _sendMessage(message) {
    try {
      log.info(
        `${this.logId} -> Sending message [id: ${message.getMessageControlId()}] ${
          this.logMessages ? message.toString('\n') : ''
        }`
      );

      const data = Vt + message.toString() + Fs + Cr;
      this.socket.write(data);
      this.statistics.addBytesSent(data.length);
    } catch (err) {
      log.error(`${this.logId} -> Error sending HL7 message: ${err.message}`);
      const idx = this.pending.indexOf(message);
      if (idx !== -1) {
        this.pending.splice(idx, 1);
      }
      // Listeners may close the socket. Continue only after they have run,
      // and only while the socket can still take another write.
      this.emit('networkError', err, () => {
        if (this._socketCanSend()) {
          message.raiseDoneEvent();
        } else {
          message.removeAllListeners('done');
        }
      });
    }
  }

  /**
   * Checks whether the socket can accept another write.
   * @function
   * @private
   * @returns {boolean} True when another message can be written.
   */
  _socketCanSend() {
    const socket = this.socket;
    return Boolean(socket && socket.writable && !socket.destroyed && !socket.writableEnded);
  }

  /**
   * Processes an HL7 message.
   * @function
   * @private
   * @param {string} hl7 - HL7 message.
   */
  _processMessage(hl7) {
    try {
      const message = new Hl7Message(hl7);

      log.info(
        `${this.logId} <- Received message [id: ${message.getMessageControlId()}] ${
          this.logMessages ? message.toString('\n') : ''
        }`
      );

      const messageToAcknowledge = this.pending.find(
        (r) => r.getMessageControlId() === message.getMessageControlId()
      );
      if (messageToAcknowledge) {
        const idx = this.pending.indexOf(messageToAcknowledge);
        if (idx !== -1) {
          this.pending.splice(idx, 1);
        }
        messageToAcknowledge.raiseAcknowledgeEvent(message);
        messageToAcknowledge.raiseDoneEvent();

        return;
      }

      this.emit('message', message, (acknowledgeMessage) => {
        if (acknowledgeMessage instanceof Hl7Message) {
          this._sendMessage(acknowledgeMessage);
        }
      });
    } catch (err) {
      log.error(`${this.logId} -> Error processing HL7 message: ${err.message}`);
      this.emit('networkError', err);
    }
  }
  //#endregion
}
//#endregion

//#region Hl7MessageProcessor
class Hl7MessageProcessor extends AsyncEventEmitter2 {
  /**
   * Creates an instance of Hl7MessageProcessor.
   * @class
   */
  constructor() {
    super();

    this.hl7Message = '';
    this.decoder = new StringDecoder('utf8');
  }

  /**
   * Processes the received data until a full HL7 message is received.
   * @function
   * @param {Buffer} data - The received data.
   */
  process(data) {
    // Accumulate received data, a character can be split between two chunks
    this.hl7Message += this.decoder.write(data);

    // One chunk can contain more than one message
    for (;;) {
      // Find start of MLLP frame, a VT character
      const startOfMllpEnvelope = this.hl7Message.indexOf(Vt);
      if (startOfMllpEnvelope === -1) {
        return;
      }

      // Look for the end of the frame, a FS and CR character
      const endOfMllpEnvelope = this.hl7Message.indexOf(Fs + Cr, startOfMllpEnvelope);
      if (endOfMllpEnvelope === -1) {
        return;
      }

      // End of block received
      const hl7Message = this.hl7Message.substring(
        startOfMllpEnvelope + 1 /* Skip VT */,
        endOfMllpEnvelope
      );
      this.hl7Message = this.hl7Message.substring(endOfMllpEnvelope + 2 /* Skip FS and CR */);

      // Emit the received message
      this.emit('message', hl7Message);
    }
  }
}
//#endregion

//#region Exports
module.exports = Network;
//#endregion
