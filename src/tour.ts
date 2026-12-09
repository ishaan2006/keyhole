import { extOf, imageMime } from "./files.ts";

export interface TourVisualization {
  file: string;
  alt: string;
  caption?: string;
}

export const VISUAL_BYTES = 10 * 1024 * 1024;

export function visualMime(file: string): string | undefined {
  return ["htm", "html"].includes(extOf(file)) ? "text/html" : imageMime(file);
}

export interface TourStop {
  title: string;
  file: string;
  start: number;
  end: number;
  note: string;
  visualization?: TourVisualization;
}

export interface Tour {
  description?: string;
  version: 1;
  title: string;
  commit: string;
  stops: TourStop[];
}

export const TOUR_BYTES = 256 * 1024;
export const SOURCE_BYTES = 1024 * 1024;

export function isTourPath(path: string): boolean {
  return /^\.keyhole\/tours\/[^/]+\.json$/.test(path);
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a JSON object.");
  return value as Record<string, unknown>;
}

function label(value: unknown, name: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error(`${name} must contain 1–${max} characters.`);
  return value.trim();
}

function repoFile(value: unknown, name: string): string {
  const file = label(value, name, 1024);
  if (/[\\\x00-\x1f]/.test(file) || file.split("/").some(part => !part || part === "." || part === "..")) throw new Error(`${name} needs a repository-relative file path.`);
  return file;
}

function parseVisualization(value: unknown, prefix: string): TourVisualization {
  const visual = record(value);
  const file = repoFile(visual.file, prefix + " visualization");
  if (!visualMime(file)) throw new Error(`${prefix} visualization needs an image or an HTML file.`);
  const alt = label(visual.alt, prefix + " visualization description", 500);
  const caption = visual.caption === undefined ? undefined : label(visual.caption, prefix + " caption", 1000);
  return {file, alt, ...(caption ? {caption} : {})};
}

export function parseTour(raw: unknown): Tour {
  const data = record(raw);
  if (data.version !== 1) throw new Error("Set the tour version to 1.");
  if (typeof data.commit !== "string" || !/^[0-9a-f]{40}$/i.test(data.commit)) throw new Error("Pin the tour to a full 40-character commit SHA.");
  if (!Array.isArray(data.stops) || !data.stops.length || data.stops.length > 40) throw new Error("A tour needs between 1 and 40 stops.");
  const stops = data.stops.map((rawStop, i) => {
    const stop = record(rawStop);
    const prefix = `Stop ${i + 1}`;
    const file = repoFile(stop.file, prefix + " file");
    const { start, end } = stop;
    if (typeof start !== "number" || typeof end !== "number" || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) throw new Error(`${prefix} needs a valid inclusive line range starting at 1 or higher.`);
    return { title: label(stop.title, prefix + " title", 120), file, start, end, note: label(stop.note, prefix + " note", 2000),
      ...(stop.visualization === undefined ? {} : {visualization: parseVisualization(stop.visualization, prefix)}) };
  });
  return { version: 1, ...(data.description === undefined ? {} : {description: label(data.description, "Tour description", 400)}), title: label(data.title, "Tour title", 120), commit: data.commit.toLowerCase(), stops };
}

export function readTour(bytes: Uint8Array): Tour {
  if (bytes.length > TOUR_BYTES) throw new Error("Tour exceeds 256 KiB.");
  return parseTour(JSON.parse(new TextDecoder().decode(bytes)));
}

export function sourceLines(bytes: Uint8Array, file: string): string[] {
  if (bytes.length > SOURCE_BYTES || bytes.includes(0)) throw new Error(`${file} must be a text file under 1 MiB.`);
  const lines = new TextDecoder("utf-8", {fatal: true}).decode(bytes).split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

export function excerpt(bytes: Uint8Array, stop: TourStop): string[] {
  const lines = sourceLines(bytes, stop.file);
  if (stop.end > lines.length) throw new Error(`${stop.file} has ${lines.length} lines at this commit. The stop ends at line ${stop.end}.`);
  return lines.slice(stop.start - 1, stop.end);
}
