import { voiceMemoryInput } from '@supplyline/core/models';
import { parseJson, route } from '@/lib/http';
import { deleteAllVoiceWords, listVoiceMemory, teachVoiceWord } from '@/services/voice-memory';

// "My voice words": the signed-in person's own list only.
export const { GET, POST, DELETE, OPTIONS } = route({
  GET: async ({ auth }) => listVoiceMemory(auth),
  POST: async ({ req, auth }) => teachVoiceWord(auth, await parseJson(req, voiceMemoryInput)),
  DELETE: async ({ auth }) => deleteAllVoiceWords(auth),
});
