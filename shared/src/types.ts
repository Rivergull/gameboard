import { z } from 'zod';

/** Ids double as file names in ./workspace, so the character set is deliberately strict. */
export const IdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'ids may only contain letters, digits, "_" and "-"');
const num = z.number().finite();

export const COLORS = ['white', 'slate', 'red', 'orange', 'yellow', 'lime', 'green', 'teal', 'blue', 'violet', 'pink'] as const;
export const ColorSchema = z.enum(COLORS);
export type Color = z.infer<typeof ColorSchema>;

export const BOARD_ICONS = [
  'layout', 'swords', 'shield', 'heart', 'zap', 'flask', 'bug', 'dna', 'map', 'coins', 'gem', 'trophy',
  'skull', 'target', 'users', 'star', 'flame', 'crown', 'refresh', 'network', 'book', 'music', 'palette', 'settings',
] as const;
export const BoardIconSchema = z.enum(BOARD_ICONS);
export type BoardIcon = z.infer<typeof BoardIconSchema>;

const base = {
  id: IdSchema,
  x: num.default(0),
  y: num.default(0),
  w: num.min(20).max(8000),
  /** Image cards: exact picture height (caption not included). Every other card: minimum height, 0 = fit content. */
  h: num.min(0).max(8000).default(0),
  z: num.optional(),
  columnId: IdSchema.optional(),
  order: num.optional(),
  unsorted: z.boolean().optional(),
  color: ColorSchema.optional(),
};

export const ValueFormatSchema = z.object({
  prefix: z.string().max(16).optional(),
  suffix: z.string().max(16).optional(),
  decimals: z.number().int().min(0).max(10).optional(),
  percent: z.boolean().optional(),
});
export type ValueFormat = z.infer<typeof ValueFormatSchema>;

export const ChecklistItemSchema = z.object({ id: IdSchema, text: z.string(), done: z.boolean().default(false) });

export const NoteCardSchema = z.object({ ...base, type: z.literal('note'), text: z.string().default('') });
export const ImageCardSchema = z.object({
  ...base, type: z.literal('image'), assetId: IdSchema, caption: z.string().default(''), frameless: z.boolean().default(false),
});
export const BoardCardSchema = z.object({ ...base, type: z.literal('board'), boardId: IdSchema });
export const ColumnCardSchema = z.object({
  ...base, type: z.literal('column'), title: z.string().default('Column'), collapsed: z.boolean().default(false),
});
export const ChecklistCardSchema = z.object({
  ...base, type: z.literal('checklist'), title: z.string().default(''), items: z.array(ChecklistItemSchema).default([]),
});
export const ValueCardSchema = z.object({
  ...base, type: z.literal('value'), label: z.string().default('Value'), key: z.string().max(80), expr: z.string().max(4000).default(''),
  format: ValueFormatSchema.optional(),
});
export const CardSchema = z.discriminatedUnion('type', [
  NoteCardSchema, ImageCardSchema, BoardCardSchema, ColumnCardSchema, ChecklistCardSchema, ValueCardSchema,
]);

export type NoteCard = z.infer<typeof NoteCardSchema>;
export type ImageCard = z.infer<typeof ImageCardSchema>;
export type BoardCard = z.infer<typeof BoardCardSchema>;
export type ColumnCard = z.infer<typeof ColumnCardSchema>;
export type ChecklistCard = z.infer<typeof ChecklistCardSchema>;
export type ValueCard = z.infer<typeof ValueCardSchema>;
export type Card = z.infer<typeof CardSchema>;
export type CardType = Card['type'];

export const SideSchema = z.enum(['top', 'right', 'bottom', 'left']);
export type Side = z.infer<typeof SideSchema>;

/** One end of a connector: attached to a card (optionally pinned to a side) or floating at a canvas point. */
export const EndpointSchema = z.union([
  z.object({ cardId: IdSchema, side: SideSchema.optional() }),
  z.object({ x: num, y: num }),
]);
export type Endpoint = z.infer<typeof EndpointSchema>;

export const ConnectorStyleSchema = z.enum(['straight', 'curve', 'elbow']);
export type ConnectorStyle = z.infer<typeof ConnectorStyleSchema>;

export const ConnectorSchema = z.object({
  id: IdSchema,
  from: EndpointSchema,
  to: EndpointSchema,
  style: ConnectorStyleSchema.default('straight'),
  dashed: z.boolean().optional(),
  color: ColorSchema.optional(),
  arrowStart: z.boolean().optional(),
  arrowEnd: z.boolean().optional(),
  label: z.string().max(400).optional(),
  /** Created automatically because a formula references the source. Hideable, and never counted in INPUTS. */
  auto: z.boolean().optional(),
});
export type Connector = z.infer<typeof ConnectorSchema>;

export const BoardMetaSchema = z.object({
  id: IdSchema,
  title: z.string().max(300).default('Untitled board'),
  slug: z.string().max(80).default(''),
  parentBoardId: IdSchema.nullable().default(null),
  color: ColorSchema.default('lime'),
  icon: BoardIconSchema.default('layout'),
});
export type BoardMeta = z.infer<typeof BoardMetaSchema>;

export const BoardSchema = BoardMetaSchema.extend({
  cards: z.record(IdSchema, CardSchema).default({}),
  connectors: z.record(IdSchema, ConnectorSchema).default({}),
});
export type Board = z.infer<typeof BoardSchema>;

export const AssetSchema = z.object({
  id: IdSchema,
  ext: z.enum(['png', 'webp', 'jpg', 'gif', 'svg']),
  name: z.string().max(300).default('image'),
  w: num.positive(),
  h: num.positive(),
});
export type Asset = z.infer<typeof AssetSchema>;

export const ManifestSchema = z.object({
  version: z.literal(1),
  id: IdSchema,
  name: z.string().max(300).default('My game'),
  rootBoardId: IdSchema,
  assets: z.record(IdSchema, AssetSchema).default({}),
});
export type Manifest = z.infer<typeof ManifestSchema>;

export const WorkspaceSchema = z.object({ manifest: ManifestSchema, boards: z.record(IdSchema, BoardSchema) });
export type Workspace = z.infer<typeof WorkspaceSchema>;

export interface Rect { x: number; y: number; w: number; h: number }

export const MIME: Record<Asset['ext'], string> = {
  png: 'image/png', webp: 'image/webp', jpg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml',
};
export const assetFile = (a: Pick<Asset, 'id' | 'ext'>) => `${a.id}.${a.ext}`;
export const extFromMime = (mime: string): Asset['ext'] | null => {
  const hit = Object.entries(MIME).find(([, m]) => m === mime.split(';')[0]!.trim().toLowerCase());
  return (hit?.[0] as Asset['ext']) ?? null;
};
