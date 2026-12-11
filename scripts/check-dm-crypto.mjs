import assert from 'node:assert/strict';
import { createIdentity, openConversation, openMessage, restoreIdentity, sealMessage } from '../shared/dm-crypto.mjs';

const [alice, bob, eve] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
const [a, b, e] = await Promise.all([createIdentity(alice), createIdentity(bob), createIdentity(eve)]);
const recovered = await restoreIdentity(bob, b.record, b.code.toUpperCase());
assert.equal(recovered.extractable, false);
await assert.rejects(restoreIdentity(bob, b.record, a.code));
await assert.rejects(restoreIdentity(alice, b.record, b.code));

const left = await openConversation(alice, a.record.public_key, a.privateKey, bob, b.record.public_key);
const right = await openConversation(bob, b.record.public_key, recovered, alice, a.record.public_key);
const outsider = await openConversation(eve, e.record.public_key, e.privateKey, alice, a.record.public_key);
assert.equal(left.safetyCode, right.safetyCode);
assert.notEqual(left.safetyCode, outsider.safetyCode);
const text = 'Encrypted hello 🔐\nनमस्ते';
const message = await sealMessage(left.key, alice, bob, text);
assert.deepEqual(await openMessage(right.key, message), { text });
assert.deepEqual(await openMessage(left.key, message), { text });
assert.deepEqual(await openMessage(right.key, await sealMessage(left.key, alice, bob, text, { replyTo: message.id })), { text, replyTo: message.id });
assert.deepEqual(await openMessage(right.key, await sealMessage(left.key, alice, bob, text, { forwarded: true })), { text, forwarded: true });
assert.notEqual(message.iv, (await sealMessage(left.key, alice, bob, text)).iv);
await assert.rejects(openMessage(outsider.key, message));
await assert.rejects(openMessage(right.key, { ...message, id: crypto.randomUUID() }));
await assert.rejects(openMessage(right.key, { ...message, sender_id: bob, recipient_id: alice }));
await assert.rejects(openMessage(right.key, { ...message, ciphertext: message.ciphertext.slice(2) }));
console.log('DM encryption, recovery, and message authentication checks passed.');
