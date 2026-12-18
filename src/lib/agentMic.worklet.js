// The worklet runs at the AudioContext's sample rate. Send mono PCM in chunks
// to keep microphone capture independent of network and rendering delays.
class AgentMic extends AudioWorkletProcessor {
  constructor() {
    super()
    this.chunk = new Float32Array(4800)
    this.offset = 0
    this.closed = false
    this.port.onmessage = () => {
      this.closed = true
      if (this.offset) this.port.postMessage(this.chunk.slice(0, this.offset))
      this.offset = 0
      this.port.postMessage(null)
    }
  }
  process(inputs) {
    if (this.closed) return false
    const channel = inputs[0]?.[0]
    if (channel) {
      for (const value of channel) {
        this.chunk[this.offset++] = value
        if (this.offset === this.chunk.length) {
          this.port.postMessage(this.chunk)
          this.offset = 0
        }
      }
    }
    return true
  }
}
registerProcessor('agent-mic', AgentMic)
