import { VoiceConfig, VoiceMetadata, VoiceProvider } from './voice-config';

import { RETIRED_OPENAI_VOICES } from '@hiper2d/ai-agents';

/**
 * OpenAI voice metadata: the 10 voices of the Realtime API that speaks since ai-agents
 * 0.47.0 (2026-12-08; gpt-4o-mini-tts shuts down 2027-01-06).
 * - Male: echo, ash, ballad, verse, cedar
 * - Female: alloy, shimmer, coral, sage, marin
 * fable, onyx and nova are gone from the Realtime set; games that stored them are read
 * as the stand-in the library speaks (verse, cedar, marin), see `getVoiceById`.
 */
const OPENAI_VOICES: VoiceMetadata[] = [
  // Male voices
  {
    id: 'echo',
    gender: 'male',
    description: 'Warm, conversational, and approachable. A friendly everyman voice with a natural, easygoing quality. Good for trustworthy characters, allies, and relatable protagonists.',
    celebrityExamples: ['Chris Pratt', 'Paul Rudd'],
  },
  {
    id: 'ash',
    gender: 'male',
    description: 'Smooth and measured with a calm, collected demeanor. Professional and articulate. Good for intelligent characters, strategists, or composed individuals.',
    celebrityExamples: ['Morgan Freeman', 'Sam Elliott'],
  },
  {
    id: 'ballad',
    gender: 'male',
    description: 'Youthful and energetic with a slightly rough edge. Enthusiastic and dynamic. Good for young characters, rebels, or those full of passion.',
    celebrityExamples: ['Tom Holland', 'Timothée Chalamet'],
  },

  {
    id: 'verse',
    gender: 'male',
    description: 'Intense and textured with a gravelly edge. Forceful when pushed, carries suspicion and accusation well. Good for storytellers, zealots, or characters with something to hide.',
    celebrityExamples: ['Mads Mikkelsen', 'Jared Harris'],
  },
  {
    id: 'cedar',
    gender: 'male',
    description: 'Deep, gritty, and commanding. A low, weighty voice with natural authority. Good for leaders, villains, or intimidating characters.',
    celebrityExamples: ['James Earl Jones', 'Idris Elba'],
  },

  // Female voices
  {
    id: 'alloy',
    gender: 'female',
    description: 'Versatile and balanced with a neutral, pleasant quality. Clear and articulate without being too distinctive. Good for everyday characters or when neutrality is needed.',
    celebrityExamples: ['Scarlett Johansson', 'Emma Stone'],
  },
  {
    id: 'shimmer',
    gender: 'female',
    description: 'Soft, gentle, and ethereal. A dreamy quality with a soothing presence. Good for mysterious characters, seers, or those with hidden depths.',
    celebrityExamples: ['Cate Blanchett', 'Tilda Swinton'],
  },
  {
    id: 'coral',
    gender: 'female',
    description: 'Warm and nurturing with a mature, caring quality. Comforting and trustworthy. Good for protective characters, mentors, or maternal figures.',
    celebrityExamples: ['Viola Davis', 'Octavia Spencer'],
  },
  {
    id: 'sage',
    gender: 'female',
    description: 'Confident and assertive with a sharp, intelligent edge. Direct and no-nonsense. Good for leaders, detectives, or strong-willed characters.',
    celebrityExamples: ['Helen Mirren', 'Judi Dench'],
  },
  {
    id: 'marin',
    gender: 'female',
    description: 'Smooth, clear, and confident, with a natural, lifelike delivery. Calm on the surface with an edge underneath. Good for protagonists, schemers, or anyone who must sound believable.',
    celebrityExamples: ['Natalie Portman', 'Rosamund Pike'],
  },
];

export class OpenAIVoiceConfig implements VoiceConfig {
  readonly provider: VoiceProvider = 'openai';

  getVoices(): VoiceMetadata[] {
    return [...OPENAI_VOICES];
  }

  getVoicesByGender(gender: 'male' | 'female'): VoiceMetadata[] {
    return OPENAI_VOICES.filter((voice) => voice.gender === gender);
  }

  /** A retired id (fable, onyx, nova) answers with the voice it is now spoken in. */
  getVoiceById(id: string): VoiceMetadata | undefined {
    const current = RETIRED_OPENAI_VOICES[id] ?? id;
    return OPENAI_VOICES.find((voice) => voice.id === current);
  }

  getPromptDescription(): string {
    const maleVoices = this.getVoicesByGender('male');
    const femaleVoices = this.getVoicesByGender('female');

    let description = 'Available OpenAI TTS Voices:\n\n';

    description += 'MALE VOICES:\n';
    maleVoices.forEach((voice) => {
      description += `- ${voice.id}: ${voice.description}`;
      if (voice.celebrityExamples.length > 0) {
        description += ` Similar to: ${voice.celebrityExamples.join(', ')}.`;
      }
      if (voice.biography) {
        description += ` Background: ${voice.biography}`;
      }
      description += '\n';
    });

    description += '\nFEMALE VOICES:\n';
    femaleVoices.forEach((voice) => {
      description += `- ${voice.id}: ${voice.description}`;
      if (voice.celebrityExamples.length > 0) {
        description += ` Similar to: ${voice.celebrityExamples.join(', ')}.`;
      }
      if (voice.biography) {
        description += ` Background: ${voice.biography}`;
      }
      description += '\n';
    });

    return description;
  }
}
