import type { PlatformId, Post } from '../types';
import { median, postEngagement } from './aggregate';

/**
 * Publicações que "estouraram": Z-score do engajamento bruto dentro de cada rede.
 *
 * z = (engajamento da publicação − média da rede) ÷ desvio padrão amostral da rede.
 * Estourou quando z > 3. Só o lado de cima é marcado. A média e o desvio são os das publicações
 * do recorte (período e filtros) que têm engajamento. Como as redes têm escalas muito diferentes,
 * cada uma tem o seu próprio corte. A base (visualizações ou impressões) não entra no
 * cálculo: serve só para posicionar a publicação no gráfico de dispersão.
 */

const MIN_POR_REDE = 8; // abaixo disso não há referência para comparar
export const LIMITE_Z = 3;

export interface ScatterPoint {
  post: Post; base: number | null; engagement: number;
  /** Z-score do engajamento na rede (null: rede com poucas publicações ou sem variação) */
  z: number | null;
  /** estourou: z acima de `LIMITE_Z` */
  outlier: boolean;
}

/** Tendência da rede: log10(1 + engajamento) = a + b · log10(1 + base), por mínimos quadrados. */
export interface Trend { platform: PlatformId; a: number; b: number; x0: number; x1: number; n: number }

/** Reta de tendência por rede, ajustada na escala log dos dois eixos. */
export function fitTrend(points: { base: number | null; engagement: number }[]): Omit<Trend, 'platform'> | null {
  const xy = points.filter((q) => q.base !== null).map((q) => [lg(q.base as number), lg(q.engagement)] as const);
  if (xy.length < MIN_POR_REDE) return null;
  const mx = xy.reduce((s, [x]) => s + x, 0) / xy.length, my = xy.reduce((s, [, y]) => s + y, 0) / xy.length;
  const sxx = xy.reduce((s, [x]) => s + (x - mx) ** 2, 0);
  if (!sxx) return null;
  const b = xy.reduce((s, [x, y]) => s + (x - mx) * (y - my), 0) / sxx;
  return { a: my - b * mx, b, x0: Math.min(...xy.map(([x]) => x)), x1: Math.max(...xy.map(([x]) => x)), n: xy.length };
}

/** Tendência de cada rede, ajustada sem as publicações que estouraram (para não puxarem a reta). */
export function networkTrends(points: ScatterPoint[]): Trend[] {
  const by = new Map<PlatformId, ScatterPoint[]>();
  for (const q of points) if (!q.outlier) (by.get(q.post.platform) ?? by.set(q.post.platform, []).get(q.post.platform)!).push(q);
  return [...by.entries()].flatMap(([platform, qs]) => { const t = fitTrend(qs); return t ? [{ platform, ...t }] : []; });
}

/** Base da taxa da publicação (visualizações ou impressões), se houver. */
export function postBase(p: Post): number | null {
  const m = p.metrics;
  const v = m.erBase === 'views' ? m.views : m.erBase === 'impressions' ? m.impressions : (m.views ?? m.impressions);
  return v !== null && v !== undefined && v > 0 ? v : null;
}

const lg = (v: number) => Math.log10(1 + v);

/**
 * Normaliza os outliers em vez de excluí-los: a publicação continua contando (volume, esforço),
 * mas o engajamento dela passa a ser a mediana do engajamento da sua rede no recorte.
 * Devolve novas publicações (as originais não são alteradas).
 */
export function normalizeOutliers(posts: Post[], points: ScatterPoint[]): Post[] {
  const porRede = new Map<PlatformId, number[]>();
  for (const q of points) (porRede.get(q.post.platform) ?? porRede.set(q.post.platform, []).get(q.post.platform)!).push(q.engagement);
  const mediana = new Map([...porRede.entries()].map(([rede, ys]) => [rede, median(ys)] as const));
  const ids = new Set(points.filter((q) => q.outlier).map((q) => q.post.id));
  if (!ids.size) return posts;
  return posts.map((p) => (ids.has(p.id) ? { ...p, metrics: { ...p.metrics, engagement: mediana.get(p.platform) ?? p.metrics.engagement } } : p));
}

/** Pontos da dispersão (só publicações com engajamento), com o Z-score e a marca de quem estourou. */
export function scatterPoints(posts: Post[]): ScatterPoint[] {
  const byNet = new Map<PlatformId, Post[]>();
  for (const p of posts) if (postEngagement(p) !== null) (byNet.get(p.platform) ?? byNet.set(p.platform, []).get(p.platform)!).push(p);
  const out: ScatterPoint[] = [];
  for (const ps of byNet.values()) {
    const ys = ps.map((p) => postEngagement(p) as number);
    const media = ys.reduce((s, y) => s + y, 0) / ys.length;
    const desvio = ys.length >= MIN_POR_REDE ? Math.sqrt(ys.reduce((s, y) => s + (y - media) ** 2, 0) / (ys.length - 1)) : 0;
    ps.forEach((p, i) => {
      const z = desvio > 0 ? (ys[i] - media) / desvio : null;
      out.push({ post: p, base: postBase(p), engagement: ys[i], z, outlier: z !== null && z > LIMITE_Z });
    });
  }
  return out;
}
