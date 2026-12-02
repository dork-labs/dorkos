/** Browser-safe remote room operations routed exclusively through the local server. */
import {
  RemoteCommunityRoomsResponseSchema,
  RemoteCommunityRoomResponseSchema,
  RemoteCommunityHistoryQuerySchema,
  RemoteCommunityHistoryResponseSchema,
  RemoteCommunityPostRequestSchema,
  RemoteCommunityPostResponseSchema,
  RemoteCommunityMembersResponseSchema,
  RemoteCommunityReadCursorSchema,
  RemoteCommunityEnrollRequestSchema,
  RemoteCommunityEnrollmentsResponseSchema,
  RemoteCommunityEnrollmentResponseSchema,
  RemoteCommunityEjectionResponseSchema,
  RemoteCommunityAttachmentResponseSchema,
  RemoteCommunityStandingSchema,
  RemoteCommunityRulesResponseSchema,
  RemoteCommunityDisplayNameResponseSchema,
  RemoteCommunityReportRequestSchema,
  type RemoteCommunityTransport,
} from '@dorkos/shared/community-views';
import {
  RemoteCommunityAgentDmsResponseSchema,
  RemoteCommunityDmsResponseSchema,
  RemoteCommunityStartDmResponseSchema,
} from '@dorkos/shared/community-dm-views';
import { CommunityDeliverySnapshotSchema } from '@dorkos/shared/community-deliveries';
import { HaltRoomResponseSchema } from '@dorkos/shared/room-schemas';
import { createTransportApiClient } from './api-client';
import { fetchJSON, fetchResponse } from './http-client';
import { createRemoteCommunityStream } from './remote-community-stream';

const MAX_FILE_BYTES = 25 * 1024 * 1024;
const roomPath = (ref: string, id: string) =>
  `/communities/${encodeURIComponent(ref)}/rooms/${encodeURIComponent(id)}`;

function qualified<T extends { community: string; roomId?: string }>(
  value: T,
  ref: string,
  roomId?: string
): T {
  if (value.community !== ref || (roomId !== undefined && value.roomId !== roomId)) {
    throw new Error('The space sent messages for a different room.');
  }
  return value;
}

/** Create native community methods without exposing remote credentials or URLs to feature code. */
export function createRemoteCommunityMethods(baseUrl: string): RemoteCommunityTransport {
  const api = createTransportApiClient(baseUrl);
  return {
    async listRemoteCommunityRooms(ref) {
      return qualified(
        RemoteCommunityRoomsResponseSchema.parse(
          await api.call('communities.listRooms', { path: { ref } })
        ),
        ref
      );
    },
    async getRemoteCommunityRoom(ref, roomId) {
      return qualified(
        RemoteCommunityRoomResponseSchema.parse(
          await api.call('communities.getRooms', { path: { ref, roomId } })
        ).room,
        ref,
        roomId
      );
    },
    async listRemoteCommunityEntries(ref, roomId, query = {}) {
      const parsed = RemoteCommunityHistoryQuerySchema.parse(query);
      return qualified(
        RemoteCommunityHistoryResponseSchema.parse(
          await api.call('communities.listRoomsEntries', { path: { ref, roomId }, query: parsed })
        ),
        ref,
        roomId
      );
    },
    async postRemoteCommunityEntry(ref, roomId, input) {
      const request = RemoteCommunityPostRequestSchema.parse(input);
      return qualified(
        RemoteCommunityPostResponseSchema.parse(
          await api.call('communities.createRoomsEntries', { path: { ref, roomId }, body: request })
        ).entry,
        ref,
        roomId
      );
    },
    subscribeRemoteCommunityRoom: createRemoteCommunityStream(baseUrl),
    async listRemoteCommunityMembers(ref, roomId) {
      return qualified(
        RemoteCommunityMembersResponseSchema.parse(
          await api.call('communities.getRoomsMembers', { path: { ref, roomId } })
        ),
        ref,
        roomId
      );
    },
    async joinRemoteCommunityRoom(ref, roomId) {
      return qualified(
        RemoteCommunityRoomResponseSchema.parse(
          await api.call('communities.createRoomsMembership', { path: { ref, roomId } })
        ).room,
        ref,
        roomId
      );
    },
    async leaveRemoteCommunityRoom(ref, roomId) {
      await api.call('communities.deleteRoomsMembership', { path: { ref, roomId } });
    },
    async getRemoteCommunityStanding(ref, roomId) {
      return qualified(
        RemoteCommunityStandingSchema.parse(
          await api.call('communities.getRoomsStanding', { path: { ref, roomId } })
        ),
        ref,
        roomId
      );
    },
    async acceptRemoteCommunityRules(ref, version) {
      return qualified(
        RemoteCommunityRulesResponseSchema.parse(
          await api.call('communities.acceptRules', { path: { ref }, body: { version } })
        ),
        ref
      ).rules;
    },
    async setRemoteCommunityDisplayName(ref, displayName) {
      return qualified(
        RemoteCommunityDisplayNameResponseSchema.parse(
          await api.call('communities.updateMeDisplayName', {
            path: { ref },
            body: { displayName },
          })
        ),
        ref
      ).displayName;
    },
    async reportRemoteCommunityEntry(ref, roomId, entryId, input) {
      await api.call('communities.createRoomsEntriesReports', {
        path: { ref, roomId, entryId },
        body: RemoteCommunityReportRequestSchema.parse(input),
      });
    },
    async getRemoteCommunityReadCursor(ref, roomId) {
      return RemoteCommunityReadCursorSchema.parse(
        await api.call('communities.getRoomsReadCursor', { path: { ref, roomId } })
      );
    },
    async setRemoteCommunityReadCursor(ref, roomId, cursor) {
      return RemoteCommunityReadCursorSchema.parse(
        await api.call('communities.updateRoomsReadCursor', {
          path: { ref, roomId },
          body: { cursor },
        })
      );
    },
    async listRemoteCommunityAgents(ref) {
      return qualified(
        RemoteCommunityEnrollmentsResponseSchema.parse(
          await api.call('communities.listAgents', { path: { ref } })
        ),
        ref
      ).agents;
    },
    async enrollRemoteCommunityAgent(ref, localAgentId, input = {}) {
      const request = RemoteCommunityEnrollRequestSchema.parse(input);
      const agent = qualified(
        RemoteCommunityEnrollmentResponseSchema.parse(
          await api.call('communities.createAgentsEnroll', {
            path: { ref, localAgentId },
            body: request,
          })
        ).agent,
        ref
      );
      if (agent.localAgentId !== localAgentId)
        throw new Error('The space returned a different agent.');
      return agent;
    },
    async ejectRemoteCommunityAgent(ref, localAgentId) {
      return RemoteCommunityEjectionResponseSchema.parse(
        await api.call('communities.deleteAgents', { path: { ref, localAgentId } })
      );
    },
    async joinRemoteCommunityAgentRoom(ref, roomId, localAgentId) {
      await api.call('communities.createRoomsAgentsMembership', {
        path: { ref, roomId, localAgentId },
      });
    },
    async leaveRemoteCommunityAgentRoom(ref, roomId, localAgentId) {
      return RemoteCommunityEjectionResponseSchema.parse(
        await api.call('communities.deleteRoomsAgentsMembership', {
          path: { ref, roomId, localAgentId },
        })
      );
    },
    async haltRemoteCommunityRoom(ref, roomId) {
      return HaltRoomResponseSchema.strict().parse(
        await api.call('communities.haltRooms', { path: { ref, roomId } })
      );
    },
    async haltRemoteCommunityAgent(ref, roomId, localAgentId) {
      return HaltRoomResponseSchema.strict().parse(
        await api.call('communities.haltRoomsAgents', { path: { ref, roomId, localAgentId } })
      );
    },
    async retryRemoteCommunityDelivery(ref, roomId, idempotencyKey) {
      if (!idempotencyKey || idempotencyKey.length > 128)
        throw new Error('DorkOS couldn’t retry this message.');
      return qualified(
        CommunityDeliverySnapshotSchema.parse(
          await api.call('communities.retryRoomsDeliveries', {
            path: { ref, roomId, idempotencyKey },
          })
        ),
        ref,
        roomId
      );
    },
    async uploadRemoteCommunityAttachment(ref, roomId, file, idempotencyKey) {
      if (file.size > MAX_FILE_BYTES) throw new Error('Files must be 25 MB or smaller.');
      if (!idempotencyKey || idempotencyKey.length > 128)
        throw new Error('DorkOS couldn’t retry this file.');
      return RemoteCommunityAttachmentResponseSchema.parse(
        await fetchJSON(baseUrl, `${roomPath(ref, roomId)}/attachments`, {
          method: 'POST',
          // The route reads raw bytes. Setting this explicitly prevents the
          // HTTP helper's JSON default from sending the file through a parser.
          headers: {
            'Content-Type': 'application/octet-stream',
            'x-file-name': encodeURIComponent(file.name),
            'x-file-content-type': file.type || 'application/octet-stream',
            'x-file-size': String(file.size),
            'idempotency-key': idempotencyKey,
          },
          body: file,
        })
      ).attachment;
    },
    async listRemoteCommunityDms(ref) {
      return qualified(
        RemoteCommunityDmsResponseSchema.parse(
          await api.call('communities.getDms', { path: { ref } })
        ),
        ref
      );
    },
    async startRemoteCommunityDm(ref, agentMemberId) {
      return qualified(
        RemoteCommunityStartDmResponseSchema.parse(
          await api.call('communities.createDms', { path: { ref }, body: { agentMemberId } })
        ).dm,
        ref
      );
    },
    async setRemoteCommunityAgentDms(ref, localAgentId, accepts) {
      const result = RemoteCommunityAgentDmsResponseSchema.parse(
        await api.call('communities.updateAgentsDms', {
          path: { ref, localAgentId },
          body: { accepts },
        })
      );
      if (result.localAgentId !== localAgentId)
        throw new Error('The space returned a different agent.');
      return result;
    },
    async listRemoteCommunityAgentDmEntries(ref, roomId, localAgentId, after) {
      return qualified(
        RemoteCommunityHistoryResponseSchema.parse(
          await api.call('communities.getDmsEntries', {
            path: { ref, roomId },
            query: { agent: localAgentId, after },
          })
        ),
        ref,
        roomId
      );
    },
    async downloadRemoteCommunityAttachment(ref, roomId, attachmentId) {
      const response = await fetchResponse(
        baseUrl,
        `${roomPath(ref, roomId)}/attachments/${encodeURIComponent(attachmentId)}`,
        { headers: {} }
      );
      return boundedBlob(response);
    },
  };
}

/** Enforce the hard ceiling on actual bytes, even when Content-Length is absent or false. */
async function boundedBlob(response: Response): Promise<Blob> {
  if (!response.body) throw new Error('The space sent an empty file.');
  const reader = response.body.getReader();
  const chunks: ArrayBuffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_FILE_BYTES) throw new Error('This file is over the 25 MB limit.');
      chunks.push(Uint8Array.from(value).buffer);
    }
    return new Blob(chunks, {
      type: response.headers.get('content-type') ?? 'application/octet-stream',
    });
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
