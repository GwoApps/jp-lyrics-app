// One media element keeps both stems sample-aligned through seeks and speed
// changes. Each splitter output is mono, upmixed to both speakers at output.
export type Levels = [voice: number, music: number];

export class StemMixer {
  private context = new AudioContext();
  private source: MediaElementAudioSourceNode;
  private split = this.context.createChannelSplitter(2);
  private gains = [this.context.createGain(), this.context.createGain()];

  constructor(audio: HTMLAudioElement) {
    this.source = this.context.createMediaElementSource(audio);
    this.gains.forEach((gain, channel) => {
      this.split.connect(gain, channel);
      gain.connect(this.context.destination);
    });
  }

  route(levels: Levels | null) {
    this.source.disconnect();
    if (levels) this.setLevels(levels);
    this.source.connect(levels ? this.split : this.context.destination);
  }

  setLevels(levels: Levels) {
    this.gains.forEach((node, i) => {
      node.gain.setTargetAtTime(levels[i] / 100, this.context.currentTime, 0.008);
    });
  }

  resume() {
    if (this.context.state !== 'running') return this.context.resume();
    return Promise.resolve();
  }

  destroy() {
    this.source.disconnect();
    void this.context.close();
  }
}
