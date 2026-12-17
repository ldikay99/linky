/** Videos de prueba hechos a partir de uno pequeño: de la duración que se pida, con o sin sonido, y uno que miente en su cabecera. */
import { BufferSource, BufferTarget, EncodedAudioPacketSource, EncodedPacket, EncodedPacketSink, EncodedVideoPacketSource, Input, MP4, Mp4OutputFormat, Output } from "mediabunny";
import { fixture } from "./archivos-fixtures.js";

export const phone = () => fixture("celular.mp4");

/** Un MP4 real de `seconds` segundos, a un cuadro por segundo (o `fps`). `pad`: bytes de relleno por cuadro, para que pese. */
export async function videoOf(seconds: number, o: { fps?: number; audio?: boolean; pad?: number } = {}): Promise<Buffer> {
  const fps = o.fps ?? 1;
  const input = new Input({ source: new BufferSource(phone()), formats: [MP4] });
  const track = (await input.getPrimaryVideoTrack())!;
  const sound = (await input.getPrimaryAudioTrack())!;
  const key = (await new EncodedPacketSink(track).getFirstPacket())!;
  const target = new BufferTarget();
  const out = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target });
  const video = new EncodedVideoPacketSource("avc");
  const audio = new EncodedAudioPacketSource("aac");
  out.addVideoTrack(video);
  if (o.audio) out.addAudioTrack(audio);
  await out.start();
  // Relleno H.264 (NAL de tipo 12, que todos los decodificadores ignoran), con su largo adelante como pide el MP4.
  const filler = o.pad ? Buffer.concat([Buffer.from([0, 0, 0, 0, 12]), Buffer.alloc(o.pad, 0xff), Buffer.from([0x80])]) : Buffer.alloc(0);
  if (o.pad) filler.writeUInt32BE(o.pad + 2, 0);
  const data = Buffer.concat([key.data, filler]);
  const config = (await track.getDecoderConfig())!;
  const n = Math.round(seconds * fps);
  for (let i = 0; i < n; i++) await video.add(new EncodedPacket(data, "key", i / fps, 1 / fps), { decoderConfig: config });
  if (o.audio) {
    const meta = { decoderConfig: (await sound.getDecoderConfig())! };
    const packets: EncodedPacket[] = [];
    for await (const p of new EncodedPacketSink(sound).packets()) packets.push(p);
    const step = packets[1].duration;
    for (let i = 0, t = 0; t + step <= seconds; i++, t += step) await audio.add(new EncodedPacket(packets[1 + (i % (packets.length - 1))].data, "key", t, step), meta);
  }
  await out.finalize();
  input.dispose();
  return Buffer.from(target.buffer!);
}

/** Un M4A real de `seconds` segundos: solo el sonido del video de prueba, repetido. */
export async function audioOf(seconds: number): Promise<Buffer> {
  const input = new Input({ source: new BufferSource(phone()), formats: [MP4] });
  const sound = (await input.getPrimaryAudioTrack())!;
  const target = new BufferTarget();
  const out = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target });
  const audio = new EncodedAudioPacketSource("aac");
  out.addAudioTrack(audio);
  await out.start();
  const meta = { decoderConfig: (await sound.getDecoderConfig())! };
  const packets: EncodedPacket[] = [];
  for await (const p of new EncodedPacketSink(sound).packets()) packets.push(p);
  const step = packets[1].duration;
  for (let i = 0, t = 0; t + step <= seconds; i++, t += step) await audio.add(new EncodedPacket(packets[1 + (i % (packets.length - 1))].data, "key", t, step), meta);
  await out.finalize();
  input.dispose();
  return Buffer.from(target.buffer!);
}

/** El mismo video con una cabecera que dice `claims` segundos: las cajas mvhd, tkhd y mdhd, no los tiempos de cada cuadro. */
export function lying(video: Buffer, claims: number): Buffer {
  const b = Buffer.from(video);
  const scale = (at: number) => b.readUInt32BE(at + 16);
  const each = (type: string, f: (at: number) => void) => {
    for (let i = b.indexOf(type); i >= 0; i = b.indexOf(type, i + 4)) f(i);
  };
  let movie = 1000;
  // Desde el nombre de la caja: versión y marcas (4), creación (4), cambio (4), escala (4), duración (4).
  each("mvhd", (i) => {
    movie = scale(i);
    if (b[i + 4] === 0) b.writeUInt32BE(Math.round(claims * movie), i + 20);
  });
  each("mdhd", (i) => b[i + 4] === 0 && b.writeUInt32BE(Math.round(claims * scale(i)), i + 20));
  each("tkhd", (i) => b[i + 4] === 0 && b.writeUInt32BE(Math.round(claims * movie), i + 24));
  return b;
}
