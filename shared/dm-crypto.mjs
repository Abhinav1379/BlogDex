const curve = { name: 'ECDH', namedCurve: 'P-256' };
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const encode = values => encoder.encode(JSON.stringify(values));
const hex = bytes => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');

function bytes(value) {
  if (!/^(?:[0-9a-f]{2})+$/u.test(value)) throw new Error('Invalid encrypted data.');
  return Uint8Array.from(value.match(/../g), byte => Number.parseInt(byte, 16));
}

function recoveryParameters(userId, publicKey, iv) {
  return { name: 'AES-GCM', iv: bytes(iv), additionalData: encode(['BlogDex DM recovery v1', userId, publicKey]) };
}

export async function createIdentity(userId) {
  const pair = await crypto.subtle.generateKey(curve, true, ['deriveBits']);
  const public_key = hex(await crypto.subtle.exportKey('raw', pair.publicKey));
  const code = crypto.getRandomValues(new Uint8Array(32));
  const recovery_iv = hex(crypto.getRandomValues(new Uint8Array(12)));
  const key = await crypto.subtle.importKey('raw', code, 'AES-GCM', false, ['wrapKey']);
  const recovery_ciphertext = hex(await crypto.subtle.wrapKey('pkcs8', pair.privateKey, key,
    recoveryParameters(userId, public_key, recovery_iv)));
  const record = { public_key, recovery_iv, recovery_ciphertext };
  return { code: hex(code), record, privateKey: await restoreIdentity(userId, record, hex(code)) };
}

export async function restoreIdentity(userId, record, code) {
  const normalized = code.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/u.test(normalized)) throw new Error('Enter the 64-character recovery code.');
  try {
    const key = await crypto.subtle.importKey('raw', bytes(normalized), 'AES-GCM', false, ['unwrapKey']);
    return await crypto.subtle.unwrapKey('pkcs8', bytes(record.recovery_ciphertext), key,
      recoveryParameters(userId, record.public_key, record.recovery_iv), curve, false, ['deriveBits']);
  } catch {
    throw new Error('This recovery code could not unlock your messaging key.');
  }
}

export async function openConversation(myId, myPublicKey, privateKey, peerId, peerPublicKey) {
  const participants = myId < peerId ? [[myId, myPublicKey], [peerId, peerPublicKey]]
    : [[peerId, peerPublicKey], [myId, myPublicKey]];
  const peerKey = await crypto.subtle.importKey('raw', bytes(peerPublicKey), curve, false, []);
  const secret = await crypto.subtle.deriveBits({ name: 'ECDH', public: peerKey }, privateKey, 256);
  const material = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey']);
  new Uint8Array(secret).fill(0);
  const fingerprint = await crypto.subtle.digest('SHA-256', encode(['BlogDex DM identities v1', participants]));
  const key = await crypto.subtle.deriveKey({
    name: 'HKDF', hash: 'SHA-256', salt: fingerprint, info: encoder.encode('BlogDex DM AES-GCM v1'),
  }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  return { key, safetyCode: hex(fingerprint).match(/.{8}/g).join(' ') };
}

function messageParameters({ id, sender_id, recipient_id, iv }) {
  return { name: 'AES-GCM', iv: bytes(iv), additionalData: encode(['BlogDex DM message v1', id, sender_id, recipient_id]) };
}

export async function sealMessage(key, sender_id, recipient_id, body, { replyTo, forwarded } = {}) {
  const message = { id: crypto.randomUUID(), sender_id, recipient_id, iv: hex(crypto.getRandomValues(new Uint8Array(12))) };
  let plaintext = encoder.encode(body);
  // Existing messages are valid UTF-8, so 0xff can introduce encrypted metadata.
  if (replyTo || forwarded) {
    const encoded = encoder.encode(replyTo ? `R${replyTo}${body}` : `F${body}`);
    plaintext = new Uint8Array(encoded.length + 1);
    plaintext[0] = 0xff;
    plaintext.set(encoded, 1);
  }
  const ciphertext = await crypto.subtle.encrypt(messageParameters(message), key, plaintext);
  return { ...message, ciphertext: hex(ciphertext) };
}

export async function openMessage(key, message) {
  const plaintext = new Uint8Array(await crypto.subtle.decrypt(messageParameters(message), key, bytes(message.ciphertext)));
  if (plaintext[0] !== 0xff) return { text: decoder.decode(plaintext) };
  const content = decoder.decode(plaintext.subarray(2));
  if (plaintext[1] === 70) return { text: content, forwarded: true };
  if (plaintext[1] === 82 && /^[0-9a-f-]{36}$/.test(content.slice(0, 36))) {
    return { text: content.slice(36), replyTo: content.slice(0, 36) };
  }
  throw new Error('Invalid message format.');
}
