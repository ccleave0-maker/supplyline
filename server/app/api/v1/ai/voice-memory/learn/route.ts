import { voiceMemoryLearnInput } from '@supplyline/core/models';
import { parseJson, route } from '@/lib/http';
import { learnVoiceCorrections } from '@/services/voice-memory';

/** What the person corrected after a voice fill (sent when they save). */
export const { POST, OPTIONS } = route({
  POST: async ({ req, auth }) => learnVoiceCorrections(auth, await parseJson(req, voiceMemoryLearnInput)),
});
