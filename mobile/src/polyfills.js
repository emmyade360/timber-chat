// Loaded first (see index.js). The crypto code expects a few web built-ins that
// React Native's JavaScript engine may lack.
import { getRandomValues } from "expo-crypto";

if (!globalThis.crypto) globalThis.crypto = {};
if (!globalThis.crypto.getRandomValues) {
  // Expo's native CSPRNG (SecureRandom on Android).
  globalThis.crypto.getRandomValues = getRandomValues;
}

if (typeof globalThis.TextEncoder === "undefined") {
  globalThis.TextEncoder = class TextEncoder {
    encode(text = "") {
      const out = [];
      for (let i = 0; i < text.length; i++) {
        let code = text.codePointAt(i);
        if (code > 0xffff) i++;
        if (code < 0x80) out.push(code);
        else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 63));
        else if (code < 0x10000) out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
        else out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 63), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
      }
      return new Uint8Array(out);
    }
  };
}

if (typeof globalThis.TextDecoder === "undefined") {
  globalThis.TextDecoder = class TextDecoder {
    decode(bytes = new Uint8Array()) {
      let text = "";
      for (let i = 0; i < bytes.length; ) {
        const byte = bytes[i++];
        let code;
        if (byte < 0x80) code = byte;
        else if (byte < 0xe0) code = ((byte & 31) << 6) | (bytes[i++] & 63);
        else if (byte < 0xf0) code = ((byte & 15) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63);
        else code = ((byte & 7) << 18) | ((bytes[i++] & 63) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63);
        text += String.fromCodePoint(code);
      }
      return text;
    }
  };
}
