import { voiceMemoryInput } from '@supplyline/core/models';
import { parseJson, route } from '@/lib/http';
import { deleteVoiceWord, updateVoiceWord } from '@/services/voice-memory';

export const { PATCH, DELETE, OPTIONS } = route({
  PATCH: async ({ req, auth, params }) => updateVoiceWord(auth, params.id!, await parseJson(req, voiceMemoryInput)),
  DELETE: async ({ auth, params }) => deleteVoiceWord(auth, params.id!),
});
