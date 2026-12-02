/**
 * 跨模組輕量相片附件櫃（`attachments`）記憶體實作（`?mock=1` 預覽與單元測試用）。
 *
 * 內建兩張輕量鐵道票根／窗景示範 SVG DataURL，可在 mock 模式下驗證縮圖、燈箱、計數徽章與運行報告單日生活掠影。
 */
import { nowUtcIso, uuid } from "../lib/db";
import type { AddAttachmentInput, AttachmentRepository } from "./attachmentRepository";
import {
  attachmentEntityKey,
  estimateAttachmentBytes,
  isAttachmentEntityType,
  maxAttachmentsForEntity,
  mimeFromDataUrl,
  validateAttachmentCaption,
  validateAttachmentDataUrl,
  type AttachmentEntityRef,
  type AttachmentEntityType,
  type AttachmentRow,
} from "../domain/attachments";

/** 將完整明文 SVG 一次性轉為合法 Base64 DataURL（避免多段獨立 Base64 字串以 `+` 串接造成中段 padding 錯位） */
function svgToBase64DataUrl(svg: string): string {
  const bytes = new TextEncoder().encode(svg);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return `data:image/svg+xml;base64,${btoa(bin)}`;
}

/** 示範票根／收據小圖（輕量 SVG Base64 DataURL） */
const DEMO_RECEIPT_SVG = svgToBase64DataUrl(
  [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 220">',
    '<rect width="320" height="220" fill="#f2ede4"/>',
    '<rect x="22" y="18" width="276" height="184" rx="6" fill="#faf6f0" stroke="#9b8a76" stroke-width="1.5" stroke-dasharray="4 3"/>',
    '<text x="42" y="54" fill="#2a2b49" font-family="serif" font-size="18" font-weight="700">CAFE RECEIPT</text>',
    '<line x1="42" y1="70" x2="278" y2="70" stroke="#b8b0c2" stroke-dasharray="3 3"/>',
    '<text x="42" y="102" fill="#474667" font-family="sans-serif" font-size="13">Hand-Drip Coffee ... NT$ 140</text>',
    '<text x="42" y="128" fill="#474667" font-family="sans-serif" font-size="13">Cinnamon Roll ...... NT$ 85</text>',
    '<circle cx="250" cy="158" r="22" fill="none" stroke="#ad3d2b" stroke-width="2" opacity="0.78"/>',
    '<text x="250" y="163" text-anchor="middle" fill="#ad3d2b" font-family="serif" font-size="11">PAID</text>',
    "</svg>",
  ].join(""),
);

/** 示範窗邊讀書風景小圖（輕量 SVG Base64 DataURL） */
const DEMO_SCENERY_SVG = svgToBase64DataUrl(
  [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 220">',
    '<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1">',
    '<stop offset="0%" stop-color="#9bacd3"/><stop offset="55%" stop-color="#c8bfe1"/>',
    '<stop offset="100%" stop-color="#ebcedb"/></linearGradient></defs>',
    '<rect width="320" height="220" fill="url(#s)"/>',
    '<path d="M0 165 Q90 130 180 150 T320 140 L320 220 L0 220 Z" fill="#383d63" opacity="0.75"/>',
    '<circle cx="244" cy="56" r="16" fill="#f7e5c5" opacity="0.9"/>',
    '<rect x="36" y="150" width="120" height="18" fill="#2c3059" ry="2"/>',
    '<rect x="46" y="155" width="16" height="8" fill="#f7e5c5"/>',
    '<rect x="70" y="155" width="16" height="8" fill="#f7e5c5"/>',
    '<rect x="94" y="155" width="16" height="8" fill="#f7e5c5"/>',
    '<rect x="118" y="155" width="16" height="8" fill="#f7e5c5"/>',
    "</svg>",
  ].join(""),
);

export interface DemoAttachmentTargets {
  ticketEntryId?: string | null;
  timetableBlockId?: string | null;
}

const clone = (r: AttachmentRow): AttachmentRow => ({ ...r });
const isAlive = (r: AttachmentRow): boolean => r.deleted_at === null;
const cmpRows = (a: AttachmentRow, b: AttachmentRow): number =>
  a.position - b.position ||
  (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0) ||
  (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export class MemoryAttachmentRepository implements AttachmentRepository {
  private readonly rows = new Map<string, AttachmentRow>();
  private readonly seedDemo: boolean;
  private readonly resolveTargets?: () => Promise<DemoAttachmentTargets>;
  private seedPromise: Promise<void> | null = null;

  constructor(opts?: {
    seedDemo?: boolean;
    resolveTargets?: () => Promise<DemoAttachmentTargets>;
  }) {
    this.seedDemo = opts?.seedDemo ?? false;
    this.resolveTargets = opts?.resolveTargets;
  }

  private async ready(): Promise<void> {
    if (!this.seedDemo) return;
    if (!this.seedPromise) {
      this.seedPromise = this.runSeed().catch(() => undefined);
    }
    await this.seedPromise;
  }

  private async runSeed(): Promise<void> {
    const targets = this.resolveTargets ? await this.resolveTargets() : {};
    const now = nowUtcIso();
    if (targets.ticketEntryId) {
      const id = "demo-att-ticket-1";
      this.rows.set(id, {
        id,
        entity_type: "ticket:entry",
        entity_id: targets.ticketEntryId,
        caption: "午後手沖咖啡與肉桂捲收據",
        mime: "image/svg+xml",
        photo_data: DEMO_RECEIPT_SVG,
        width: 320,
        height: 220,
        byte_size: estimateAttachmentBytes(DEMO_RECEIPT_SVG),
        position: 0,
        created_at: now,
        updated_at: now,
        deleted_at: null,
      });
    }
    if (targets.timetableBlockId) {
      const id = "demo-att-block-1";
      this.rows.set(id, {
        id,
        entity_type: "timetable:block",
        entity_id: targets.timetableBlockId,
        caption: "黃昏時分的窗邊桌面與電車風景",
        mime: "image/svg+xml",
        photo_data: DEMO_SCENERY_SVG,
        width: 320,
        height: 220,
        byte_size: estimateAttachmentBytes(DEMO_SCENERY_SVG),
        position: 0,
        created_at: now,
        updated_at: now,
        deleted_at: null,
      });
    }
  }

  async listCountsByType(entityType: AttachmentEntityType): Promise<Record<string, number>> {
    await this.ready();
    const out: Record<string, number> = {};
    for (const r of this.rows.values()) {
      if (!isAlive(r) || r.entity_type !== entityType) continue;
      out[r.entity_id] = (out[r.entity_id] ?? 0) + 1;
    }
    return out;
  }

  async listAllCounts(): Promise<Record<string, number>> {
    await this.ready();
    const out: Record<string, number> = {};
    for (const r of this.rows.values()) {
      if (!isAlive(r)) continue;
      const k = attachmentEntityKey(r.entity_type, r.entity_id);
      out[k] = (out[k] ?? 0) + 1;
    }
    return out;
  }

  async listByEntity(entityType: AttachmentEntityType, entityId: string): Promise<AttachmentRow[]> {
    await this.ready();
    if (!entityId) return [];
    const list: AttachmentRow[] = [];
    for (const r of this.rows.values()) {
      if (isAlive(r) && r.entity_type === entityType && r.entity_id === entityId) {
        list.push(clone(r));
      }
    }
    return list.sort(cmpRows);
  }

  async listByEntities(refs: readonly AttachmentEntityRef[]): Promise<AttachmentRow[]> {
    await this.ready();
    if (!refs.length) return [];
    const want = new Set(refs.map((r) => attachmentEntityKey(r.entityType, r.entityId)));
    const list: AttachmentRow[] = [];
    for (const r of this.rows.values()) {
      if (isAlive(r) && want.has(attachmentEntityKey(r.entity_type, r.entity_id))) {
        list.push(clone(r));
      }
    }
    return list.sort(cmpRows);
  }

  async listByIds(ids: readonly string[]): Promise<AttachmentRow[]> {
    await this.ready();
    if (!ids.length) return [];
    const want = new Set<string>();
    for (const raw of ids) {
      const id = raw?.trim();
      if (id) want.add(id);
    }
    if (!want.size) return [];
    const list: AttachmentRow[] = [];
    for (const id of want) {
      const r = this.rows.get(id);
      if (r && isAlive(r)) list.push(clone(r));
    }
    return list.sort(cmpRows);
  }

  async getAttachment(id: string, opts?: { withDeleted?: boolean }): Promise<AttachmentRow | null> {
    await this.ready();
    const r = this.rows.get(id);
    if (!r) return null;
    if (r.deleted_at !== null && !opts?.withDeleted) return null;
    return clone(r);
  }

  async addAttachment(input: AddAttachmentInput): Promise<AttachmentRow> {
    await this.ready();
    if (!isAttachmentEntityType(input.entityType)) {
      throw new RangeError("不支援的附件類型");
    }
    const entityId = input.entityId.trim();
    if (!entityId) throw new RangeError("缺少附件歸屬項目");
    const photoData = validateAttachmentDataUrl(input.photoData);
    const caption = validateAttachmentCaption(input.caption);
    const mime = input.mime?.trim() || mimeFromDataUrl(photoData);
    const width = typeof input.width === "number" && Number.isFinite(input.width) ? Math.round(input.width) : null;
    const height = typeof input.height === "number" && Number.isFinite(input.height) ? Math.round(input.height) : null;
    const byteSize =
      typeof input.byteSize === "number" && Number.isFinite(input.byteSize)
        ? Math.round(input.byteSize)
        : estimateAttachmentBytes(photoData);

    const existing = Array.from(this.rows.values()).filter(
      (r) => isAlive(r) && r.entity_type === input.entityType && r.entity_id === entityId,
    );
    const cap = maxAttachmentsForEntity(input.entityType);
    if (existing.length >= cap) {
      throw new RangeError(`每筆紀錄最多附加 ${cap} 張相片`);
    }
    const maxPos = existing.reduce((m, r) => Math.max(m, r.position), -1);
    const now = nowUtcIso();
    const row: AttachmentRow = {
      id: uuid(),
      entity_type: input.entityType,
      entity_id: entityId,
      caption,
      mime,
      photo_data: photoData,
      width,
      height,
      byte_size: byteSize,
      position: maxPos + 1,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };
    this.rows.set(row.id, row);
    return clone(row);
  }

  async updateCaption(id: string, rawCaption: string): Promise<AttachmentRow> {
    await this.ready();
    const cur = this.rows.get(id);
    if (!cur || !isAlive(cur)) throw new RangeError("找不到這張相片附件");
    const caption = validateAttachmentCaption(rawCaption);
    if (caption === cur.caption) return clone(cur);
    cur.caption = caption;
    cur.updated_at = nowUtcIso();
    return clone(cur);
  }

  async deleteAttachment(id: string): Promise<void> {
    await this.ready();
    const cur = this.rows.get(id);
    if (!cur || !isAlive(cur)) return;
    const now = nowUtcIso();
    cur.deleted_at = now;
    cur.updated_at = now;
  }
}
