/**
 * RT-MEDIA-01. In the sealed Linux fixture, from apps/e2e:
 * node --import tsx codex-native/launch.ts --image-input
 */
import assert from 'node:assert/strict';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import type { UploadResponse } from '@dorkos/shared/schemas';
import { bindings, hostApi, type Boot } from './host-api.js';
import type { HostReply } from './responses-fixture.js';

const size = 16;
const pixels = Buffer.alloc(size * size * 4, 255);
// Two horizontal bands. Check decoded pixels even if Codex re-encodes the PNG.
pixels.fill(Buffer.from([0, 0, 0, 255]), 0, pixels.length / 2);

/** Ask only for the uploaded picture and require its pixels on the same native thread. */
export function imageScenario() {
  let upload: { path: string; content: string } | undefined;
  let requested: { thread: string; callId: string } | undefined;
  let encoded: string | undefined;
  let failure: string | undefined;
  function check(condition: unknown, reason: string): asserts condition {
    if (!condition) {
      failure ??= reason;
      throw new Error(reason);
    }
  }

  const reply: HostReply = (thread, input, tools, callId) => {
    check(upload && !encoded && !failure && Array.isArray(input), 'Unexpected image request');
    if (!requested) {
      const user = input.filter((item) => item.role === 'user').at(-1);
      const reference = upload.content;
      check(
        Array.isArray(user?.content) &&
          user.content.some(
            (part: { type: string; text?: string }) =>
              part.type === 'input_text' && part.text?.includes(reference)
          ),
        'The user message is missing the uploaded reference'
      );
      check(
        tools?.some((tool) => tool.type === 'function' && tool.name === 'view_image'),
        'Native Codex did not offer view_image'
      );
      requested = { thread, callId };
      return { tool: 'view_image', args: { path: upload.path } };
    }
    check(thread === requested.thread, 'The image result arrived on a different thread');
    const results = input.filter(
      (item) => item.type === 'function_call_output' && item.call_id === requested?.callId
    );
    check(
      results.length === 1 && Array.isArray(results[0].output),
      'Expected one image tool response'
    );
    const images = results[0].output.filter(
      (item: { type: string }) => item.type === 'input_image'
    );
    check(images.length === 1, 'The tool response did not contain one image');
    const match = /^data:image\/(?:png|jpeg);base64,([A-Za-z0-9+/]+=*)$/.exec(images[0].image_url);
    check(match?.[1], 'Expected an inline image from view_image');
    encoded = match[1];
    return 'I received the picture.';
  };

  async function run(boot: Boot, dorkHome: string, project: string, interrupted: AbortSignal) {
    const { start, api, send, checkProvider } = hostApi(boot, project, interrupted);
    const host = await start();
    const png = await sharp(pixels, { raw: { width: size, height: size, channels: 4 } })
      .png()
      .toBuffer();
    const form = new FormData();
    form.append('files', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'bands.png');
    const { uploads } = await api<UploadResponse>(
      `uploads?cwd=${encodeURIComponent(project)}`,
      form
    );
    assert.equal(uploads.length, 1);
    const image = uploads[0]!;
    assert.match(image.filename, /^[a-f0-9]{8}-bands\.png$/);
    const reference = join('.dork', '.temp', 'uploads', image.filename);
    const path = join(project, reference);
    assert.equal(image.savedPath, path);
    assert.equal(await realpath(path), path);
    upload = {
      path,
      content: `Please read the following uploaded file(s):\n- ${reference}\n\nDescribe this picture.`,
    };
    const { chat } = await send(upload.content).catch((error) => {
      throw failure ? new Error(failure) : error;
    });
    await host.close();
    await checkProvider();
    assert.ok(requested && encoded, 'Missing native image exchange');
    assert.deepEqual(bindings(dorkHome), new Map([[chat, requested.thread]]));
    const { data, info } = await sharp(Buffer.from(encoded, 'base64'), {
      limitInputPixels: size * size,
    })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height, info.channels], [size, size, 4]);
    assert.ok(data.equals(pixels), 'Codex returned a different picture');
  }
  return { reply, run };
}
