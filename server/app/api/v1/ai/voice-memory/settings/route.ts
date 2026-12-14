import { voiceMemorySettingsInput } from '@supplyline/core/models';
import { parseJson, route } from '@/lib/http';
import { setVoiceMemoryLearn } from '@/services/voice-memory';

/** "Learn from my corrections" on / off (per person). */
export const { PUT, OPTIONS } = route({
  PUT: async ({ req, auth }) => setVoiceMemoryLearn(auth, (await parseJson(req, voiceMemorySettingsInput)).learn),
});
