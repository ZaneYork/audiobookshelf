const buffer = require('node:buffer')

if (!buffer.SlowBuffer) {
  function SlowBuffer(length) {
    return Buffer.allocUnsafeSlow(Number(length) || 0)
  }
  Object.setPrototypeOf(SlowBuffer.prototype, Buffer.prototype)
  Object.setPrototypeOf(SlowBuffer, Buffer)
  buffer.SlowBuffer = SlowBuffer
}

module.exports = buffer
