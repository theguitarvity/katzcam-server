// Just enough ONVIF over plain TCP. Cheap cameras often serve ONE connection at a
// time, so a connection is opened per request and never held idle.
import { ascii, latin1 } from './bytes.ts';
import type { Platform } from './platform.ts';

export type OnvifTarget = { host: string; port: number };

const NAMESPACES =
  'xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:tds="http://www.onvif.org/ver10/device/wsdl" ' +
  'xmlns:trt="http://www.onvif.org/ver10/media/wsdl" xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl" ' +
  'xmlns:tt="http://www.onvif.org/ver10/schema"';

export async function soap(
  platform: Platform,
  target: OnvifTarget,
  service: string,
  body: string,
  timeoutMs = 6000,
): Promise<{ status: number; text: string }> {
  const xml = `<?xml version="1.0" encoding="utf-8"?><s:Envelope ${NAMESPACES}><s:Body>${body}</s:Body></s:Envelope>`;
  const connection = await platform.connect(target.host, target.port, timeoutMs);
  return new Promise((resolve, reject) => {
    let reply = '';
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      connection.close();
      const status = Number(reply.split(' ')[1]);
      if (status) resolve({ status, text: reply.slice(reply.indexOf('\r\n\r\n') + 4) });
      else reject(error ?? new Error('connection closed without a reply'));
    };
    const timer = setTimeout(() => finish(new Error('no reply')), timeoutMs);
    connection.onData(data => {
      reply += latin1(data);
      if (reply.includes('Envelope>')) finish();
    });
    connection.onClose(finish);
    connection.write(
      ascii(
        `POST /onvif/${service} HTTP/1.1\r\nHost: ${target.host}:${target.port}\r\n` +
          `Content-Type: application/soap+xml; charset=utf-8\r\nContent-Length: ${xml.length}\r\n\r\n${xml}`,
      ),
    );
  });
}

/** Media profile tokens, needed to address PTZ. */
export async function profiles(platform: Platform, target: OnvifTarget): Promise<string[]> {
  const { status, text } = await soap(platform, target, 'media_service', '<trt:GetProfiles/>', 20000);
  if (status !== 200) throw new Error(`GetProfiles: HTTP ${status}`);
  return [...text.matchAll(/Profiles[^>]*token="([^"]*)"/g)].map(match => match[1]);
}
