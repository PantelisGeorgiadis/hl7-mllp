//#region Statistics
class Statistics {
  /**
   * Creates an instance of Statistics.
   * @class
   */
  constructor() {
    this.bytesReceived = 0;
    this.bytesSent = 0;
  }

  /**
   * Gets the received bytes.
   * @function
   * @returns {number} Received bytes.
   */
  getBytesReceived() {
    return this.bytesReceived;
  }

  /**
   * Gets the sent bytes.
   * @function
   * @returns {number} Sent bytes.
   */
  getBytesSent() {
    return this.bytesSent;
  }

  /**
   * Adds bytes to the received bytes.
   * @function
   * @param {number} bytes - Bytes to add.
   */
  addBytesReceived(bytes) {
    this.bytesReceived += bytes;
  }

  /**
   * Adds bytes to the sent bytes.
   * @function
   * @param {number} bytes - Bytes to add.
   */
  addBytesSent(bytes) {
    this.bytesSent += bytes;
  }

  /**
   * Adds values from other statistics.
   * @function
   * @param {Statistics} statistics - Statistics to add.
   */
  addFromOtherStatistics(statistics) {
    this.addBytesReceived(statistics.getBytesReceived());
    this.addBytesSent(statistics.getBytesSent());
  }

  /**
   * Resets received and sent bytes.
   * @function
   */
  reset() {
    this.bytesReceived = 0;
    this.bytesSent = 0;
  }

  /**
   * Gets the statistics description.
   * @function
   * @returns {string} Statistics description.
   */
  toString() {
    return `Sent: ${this._formatBytes(this.getBytesSent())}, Received: ${this._formatBytes(
      this.getBytesReceived()
    )}`;
  }

  //#region Private Methods
  /**
   * Formats bytes to size in KB, MB, GB, TB, and PB.
   * @param {number} bytes Number of bytes to format.
   * @function
   * @private
   * @returns {string} Formatted size.
   */
  _formatBytes(bytes) {
    if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) {
      return '0 Bytes';
    }

    const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB', 'PB'];
    const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), sizes.length - 1);

    return `${parseFloat((bytes / Math.pow(1024, i)).toFixed(3))} ${sizes[i]}`;
  }
  //#endregion
}
//#endregion

//#region Exports
module.exports = Statistics;
//#endregion
