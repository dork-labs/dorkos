import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import type { HistoryMessage, UploadResponse } from '@dorkos/shared/schemas';
import type { CompletionRequest } from './text-model.js';

const size = 16;
const pixels = Buffer.alloc(size * size * 4, 255);
pixels.fill(Buffer.from([0, 0, 0, 255]), 0, pixels.length / 2);

/** Match one advertised read to the uploaded PNG, returned pixels and saved chat. */
export function imageScenario() {
  const callId = `call_${randomUUID()}`;
  let picture: { filePath: string; content: string } | undefined;
  let requested = false;
  let encoded: string | undefined;

  async function upload(project: string, post: (form: FormData) => Promise<UploadResponse>) {
    const png = await sharp(pixels, { raw: { width: size, height: size, channels: 4 } })
      .png()
      .toBuffer();
    const form = new FormData();
    form.append('files', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'bands.png');
    const { uploads } = await post(form);
    assert.equal(uploads.length, 1);
    const file = uploads[0]!;
    assert.match(file.filename, /^[a-f0-9]{8}-bands\.png$/);
    const reference = join('.dork', '.temp', 'uploads', file.filename);
    const filePath = join(project, reference);
    assert.equal(file.savedPath, filePath);
    assert.equal(await realpath(filePath), filePath);
    const content = `Please read the following uploaded file(s):\n- ${reference}\n\nDescribe this picture.`;
    picture = { filePath, content };
    return content;
  }

  function reply({ messages, tools }: CompletionRequest) {
    assert.ok(picture && !encoded, 'Unexpected image request');
    const user = messages.find(({ role }) => role === 'user');
    const text =
      typeof user?.content === 'string' ? user.content : user?.content?.map((p) => p.text).join('');
    assert.ok(text?.includes(picture.content), 'Missing the original uploaded reference');
    if (!requested) {
      assert.ok(
        tools?.some((t) => t.type === 'function' && t.function?.name === 'read'),
        'OpenCode did not offer read'
      );
      requested = true;
      return { callId, filePath: picture.filePath };
    }
    const result = messages.findIndex((m) => m.role === 'tool' && m.tool_call_id === callId);
    assert.ok(result >= 0, 'Missing the matching read result');
    // The chat-completions wire can carry the picture after the tool's text.
    const images = messages
      .slice(result)
      .flatMap(({ content }) =>
        Array.isArray(content) ? content.filter((p) => p.type === 'image_url') : []
      );
    assert.equal(images.length, 1, 'Expected one image after the read');
    const match = /^data:image\/(?:png|jpeg);base64,([A-Za-z0-9+/]+=*)$/.exec(
      images[0]?.image_url?.url ?? ''
    );
    assert.ok(match?.[1], 'Expected inline image pixels');
    encoded = match[1];
    return 'I received the picture.';
  }

  async function verify(messages: HistoryMessage[]) {
    assert.ok(picture && encoded, 'Missing native image exchange');
    const calls = messages.flatMap((message) => message.toolCalls ?? []);
    assert.equal(calls.length, 1);
    const call = calls[0]!;
    assert.equal(call.toolCallId, callId);
    assert.equal(call.toolName, 'read');
    assert.equal(call.status, 'complete');
    assert.ok(call.input, 'Missing read arguments in the saved chat');
    assert.equal(JSON.parse(call.input).filePath, picture.filePath);
    const { data, info } = await sharp(Buffer.from(encoded, 'base64'), {
      limitInputPixels: size * size,
    })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    assert.deepEqual([info.width, info.height, info.channels], [size, size, 4]);
    assert.ok(data.equals(pixels), 'OpenCode returned a different picture');
  }
  return { upload, reply, verify };
}
