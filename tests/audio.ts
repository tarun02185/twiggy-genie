import { BufferTarget, EncodedAudioPacketSource, EncodedPacket, Mp4OutputFormat, OggOutputFormat, Output, WebMOutputFormat } from "mediabunny";

// Mux silent 20 ms Opus frames without a microphone, external files or a codec service.
export async function silentClip(type: "webm" | "ogg" | "mp4", seconds: number) {
  const target = new BufferTarget();
  const format = type === "webm" ? new WebMOutputFormat() : type === "ogg" ? new OggOutputFormat() : new Mp4OutputFormat();
  const output = new Output({ format, target });
  const audio = new EncodedAudioPacketSource("opus");
  output.addAudioTrack(audio);
  await output.start();
  for (let i = 0; i < seconds * 50; i++) {
    await audio.add(new EncodedPacket(new Uint8Array([248, 255, 254]), "key", i / 50, 0.02), i ? undefined : {
      decoderConfig: { codec: "opus", sampleRate: 48_000, numberOfChannels: 1,
        description: new Uint8Array([...Buffer.from("OpusHead"), 1, 1, 0, 0, 128, 187, 0, 0, 0, 0, 0]) },
    });
  }
  await output.finalize();
  return Buffer.from(target.buffer!);
}
