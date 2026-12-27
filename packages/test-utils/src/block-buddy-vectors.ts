/**
 * Values pinned from `blockbuddies` 1.11.0 (DOR-3065): an agent id, the nickname
 * it draws, the hash that nickname gives, and the look it has. Every id is made
 * up. The `support-bot-7` row is also listed in the package's own hand-off.
 *
 * One list for both halves: the server's test holds the id to the nickname, the
 * client's holds the nickname to the hash and the look. Moving to a new package
 * version means running those two tests again and changing nothing here. A row
 * that no longer holds means faces people already know would change, so the
 * owner decides that, not the upgrade.
 *
 * @module test-utils/block-buddy-vectors
 */
export const BLOCK_BUDDY_VECTORS = [
  {
    agentId: '01JKABC0000500000000000000',
    nickname: 'Twinkle Orbie',
    hash: '0x23fd8a6989ca1dce90e142f25e22399a2be3aac72f4b0faa65cd7e77d490c7a9',
    look: { scheme: 'duo', hue: 'Vermilion' },
  },
  {
    agentId: '01JKABC0000600000000000000',
    nickname: 'Pollen Ohm',
    hash: '0x4bf9f4c24cba12dce01b1ff3b8b440d3f016f1c89e73b55527d9be498485c14e',
    look: { scheme: 'mono', hue: 'Violet' },
  },
  {
    agentId: '01JKABC0000900000000000000',
    nickname: 'Radar Grip',
    hash: '0x338556c7b164d443469e8142a45b3873c247d5f056090d336a68d8733cd164d3',
    look: { scheme: 'poster', hue: 'Rose' },
  },
  {
    agentId: 'support-bot-7',
    nickname: 'Heavy Kakapo',
    hash: '0xa4ba1050a1ff5d102175009377ac45f5c3a39b4322b879f99a5719a2f577cdb1',
    look: { scheme: 'mono', hue: 'Citron' },
  },
] as const;
