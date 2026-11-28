// Talk-back through a vendor RTSP extension seen on Yoosee-family cameras (no
// session, no password). Wire format as described by
// github.com/realldz/yoosee-intercom (MIT). A camera accepting it does not prove
// its speaker plays it.
import { ascii, concat, latin1 } from './bytes.ts';
import { sleep, type Platform, type TcpConnection } from './platform.ts';

export const INTERCOM_FRAME = 320; // bytes of signed 16-bit mono per packet

const command = (host: string, action: 'OPEN' | 'CLOSE', cseq: number) =>
  ascii(
    `USER_CMD_SET rtsp://${host}/onvif1 RTSP/1.0\r\nCSeq: ${cseq}\r\nContent-length: strlen(Content-type)\r\nContent-type: AudioCtlCmd:${action}\r\n\r\n`,
  );

export function framePacket(pcm: Uint8Array): Uint8Array {
  const length = 12 + pcm.length;
  const head = new Uint8Array(16); // "$", channel 2, little-endian length, 12 zero bytes
  head.set([0x24, 0x02, length & 0xff, length >> 8]);
  return concat([head, pcm]);
}

/** Opens the channel and resolves with the camera's status line. */
export async function openIntercom(
  platform: Platform,
  host: string,
  port = 554,
  timeoutMs = 15000,
): Promise<{ status: string; send(pcm: Uint8Array): void; close(): Promise<void> }> {
  const connection: TcpConnection = await platform.connect(host, port, timeoutMs);
  const status = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('intercom: no reply')), timeoutMs);
    connection.onData(data => {
      clearTimeout(timer);
      resolve(latin1(data).split('\r\n')[0]);
    });
    connection.onClose(() => {
      clearTimeout(timer);
      reject(new Error('intercom: camera closed the connection'));
    });
    connection.write(command(host, 'OPEN', 8));
  }).catch(error => {
    connection.close();
    throw error;
  });
  return {
    status,
    send: pcm => connection.write(framePacket(pcm)),
    async close() {
      connection.write(command(host, 'CLOSE', 10));
      await sleep(100);
      connection.close();
    },
  };
}

/**
 * Queues microphone audio and paces it into the intercom channel, which is opened
 * on demand and closed after a short silence.
 */
export class Talker {
  private platform: Platform;
  private host: string;
  private log: (line: string) => void;
  private pending: Uint8Array = new Uint8Array(0);
  private running = false;

  constructor(platform: Platform, host: string, log: (line: string) => void = () => {}) {
    this.platform = platform;
    this.host = host;
    this.log = log;
  }

  /** `pcm`: signed 16-bit mono at `rate`. */
  speak(pcm: Uint8Array, rate: number): void {
    if (this.pending.length < rate * 2 * 4) this.pending = concat([this.pending, pcm]);
    if (!this.running) void this.run(rate);
  }

  private async run(rate: number): Promise<void> {
    this.running = true;
    let channel: Awaited<ReturnType<typeof openIntercom>> | null = null;
    try {
      channel = await openIntercom(this.platform, this.host);
      const frameMs = (INTERCOM_FRAME / 2 / rate) * 1000;
      let due = Date.now();
      let idle = 0;
      let sent = 0;
      while (idle < 1500) {
        if (this.pending.length >= INTERCOM_FRAME) {
          channel.send(this.pending.slice(0, INTERCOM_FRAME));
          this.pending = this.pending.slice(INTERCOM_FRAME);
          sent++;
          idle = 0;
          due = Math.max(due + frameMs, Date.now() - 200);
          if (due > Date.now()) await sleep(due - Date.now());
        } else {
          await sleep(20);
          idle += 20;
          due = Date.now();
        }
      }
      this.log(`talk: ${((sent * frameMs) / 1000).toFixed(1)} s sent`);
    } catch (error) {
      this.log(`talk failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      await channel?.close();
      this.pending = new Uint8Array(0);
      this.running = false;
    }
  }
}
