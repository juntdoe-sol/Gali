/** Each skill's pixel icon, for the app's buttons (ui/) and the Fight Club canvas (engine/brawlore.ts). */
import type { PixName } from '../../ui/pixIcons';
import type { SkillId } from './sim';

export const SKILL_ICON: Record<SkillId, PixName> = {
  moon: 'jump', rush: 'bolt', quake: 'pick', whirl: 'sparkle', dive: 'fire', guard: 'gem',
  grab: 'fist', magnet: 'keys', dynamite: 'fire', geyser: 'wave', cavein: 'cave', tunnel: 'mole',
  slide: 'sk-slide', boomerang: 'sk-boomerang', sonar: 'sk-sonar', boulder: 'sk-boulder', meteor: 'sk-meteor', drill: 'sk-drill',
  inferno: 'sk-inferno', jade: 'sk-jade', taiji: 'sk-taiji', thunder: 'sk-thunder', pillar: 'sk-pillar',
};
