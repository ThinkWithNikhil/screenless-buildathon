import type { Track } from "./player";

// Pan each drop or birdcall separately and leave silence on both ends so
// there is no seam at the loop point.
function details(context: AudioContext, rain: boolean) {
  const rate = 24000;
  const buffer = context.createBuffer(2, rate * (rain ? 13 : 29), rate);
  const left = buffer.getChannelData(0);
  const right = buffer.getChannelData(1);
  const random = Math.random;
  for (let time = 0.3; time < buffer.duration - 1.5; time += rain ? 0.005 + random() * 0.04 : 2 + random() * 6) {
    const pan = random();
    const base = rain ? 650 + random() * 3900 : 1650 + random() * 960;
    const count = rain ? 1 : 2 + Math.floor(random() * 3);
    const level = (rain ? 0.085 : 0.035) * (0.25 + random() ** 2);
    for (let call = 0; call < count; call++) {
      const start = Math.floor(rate * (time + call * 0.25));
      const length = Math.floor(rate * (rain ? 0.02 : 0.1 + random() * 0.11));
      const frequency = base * (1 + random() * 0.2);
      let phase = 0;
      for (let i = 0; i < length; i++) {
        const t = i / length;
        const shape = rain ? Math.exp(-9 * t) : Math.sin(Math.PI * t) ** 2;
        const bend = rain ? 0.25 * t : 0.21 * Math.sin(4 * t) + 0.015 * Math.sin(36 * t);
        phase += 2 * Math.PI * frequency * (1 + bend) / rate;
        const sample = level * Math.sin(phase) * shape;
        left[start + i] += sample * (1.15 - pan);
        right[start + i] += sample * (pan + 0.15);
      }
    }
  }
  return buffer;
}

// The filters and slow gain changes run on the audio thread. Independent
// modulation rates keep the surf and canopy moving even in a background tab.
export function createSynth(context: AudioContext) {
  const noise = context.createBuffer(2, 24000 * 7, 24000);
  for (let channel = 0; channel < 2; channel++) {
    const samples = noise.getChannelData(channel);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
  }
  const volume = context.createGain();
  volume.gain.value = 0;
  const sleep = context.createGain();
  volume.connect(sleep).connect(context.destination);

  function scene(track: Track) {
    const output = context.createGain();
    output.gain.value = 0;
    output.connect(volume);
    const sources: AudioScheduledSourceNode[] = [];
    function loop(buffer: AudioBuffer) {
      const node = context.createBufferSource();
      node.buffer = buffer;
      node.loop = true;
      node.start();
      sources.push(node);
      return node;
    }

    const bed = loop(noise);
    function layer(type: BiquadFilterType, hz: number, level: number, depth: number, speed: number) {
      const filter = context.createBiquadFilter();
      filter.type = type;
      filter.frequency.value = hz;
      filter.Q.value = 0.55;
      const mix = context.createGain();
      mix.gain.value = level;
      bed.connect(filter).connect(mix).connect(output);
      const swell = context.createOscillator();
      const modulation = context.createGain();
      swell.frequency.value = speed;
      modulation.gain.value = depth;
      swell.connect(modulation).connect(mix.gain);
      swell.start();
      sources.push(swell);
    }

    if (track === "ocean") {
      layer("lowpass", 280, 0.48, 0.2, 0.081);
      layer("bandpass", 620, 0.17, 0.11, 0.116);
      layer("bandpass", 2750, 0.055, 0.04, 0.124);
    } else if (track === "rain") {
      layer("lowpass", 740, 0.25, 0.03, 0.053);
      layer("bandpass", 3200, 0.098, 0.012, 0.196);
      loop(details(context, true)).connect(output);
    } else {
      layer("lowpass", 350, 0.24, 0.12, 0.071);
      layer("bandpass", 1850, 0.048, 0.025, 0.185);
      loop(details(context, false)).connect(output);
    }

    output.gain.setTargetAtTime(1, context.currentTime, 0.09);
    return () => {
      const now = context.currentTime;
      output.gain.setTargetAtTime(0, now, 0.04);
      bed.onended = () => output.disconnect();
      for (const source of sources) source.stop(now + 0.25);
    };
  }

  let fadeOut: (() => void) | undefined;
  return {
    select(track: Track) {
      const previous = fadeOut;
      fadeOut = scene(track);
      previous?.();
    },
    setVolume(value: number) {
      volume.gain.setTargetAtTime(value ** 1.6, context.currentTime, 0.02);
    },
    setDeadline(endsAt: number | null) {
      const now = context.currentTime;
      sleep.gain.cancelScheduledValues(now);
      sleep.gain.setValueAtTime(1, now);
      if (endsAt !== null) {
        const end = now + Math.max(0, (endsAt - Date.now()) / 1000);
        sleep.gain.setValueAtTime(1, Math.max(now, end - 3));
        sleep.gain.linearRampToValueAtTime(0, end);
      }
    },
    close() {
      fadeOut?.();
      const release = () => { void context.close().catch(() => {}); };
      if (context.state === "running") setTimeout(release, 250);
      else release();
    },
  };
}
