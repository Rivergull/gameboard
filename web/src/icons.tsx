import {
  Book, Bug, Coins, Crown, Dna, Flame, FlaskConical, Gem, Heart, LayoutDashboard, Map as MapIcon, Music, Network, Palette, RefreshCw,
  Settings, Shield, Skull, Star, Swords, Target, Trophy, Users, Zap, type LucideIcon,
} from 'lucide-react';
import type { BoardIcon } from '@gameboard/shared';

export const GLYPHS: Record<BoardIcon, LucideIcon> = {
  layout: LayoutDashboard, swords: Swords, shield: Shield, heart: Heart, zap: Zap, flask: FlaskConical, bug: Bug, dna: Dna, map: MapIcon, coins: Coins, gem: Gem, trophy: Trophy,
  skull: Skull, target: Target, users: Users, star: Star, flame: Flame, crown: Crown, refresh: RefreshCw, network: Network, book: Book, music: Music, palette: Palette, settings: Settings,
};
export function BoardGlyph({ icon, size }: { icon: BoardIcon; size: number }) {
  const G = GLYPHS[icon] ?? LayoutDashboard;
  return <G size={size} strokeWidth={1.75} aria-hidden />;
}
