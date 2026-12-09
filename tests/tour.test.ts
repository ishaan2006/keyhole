import { describe, expect, it } from "vitest";
import manifest from "../.keyhole/tours/how-keyhole-works.json";
import { excerpt, parseTour, readTour, isTourPath, TOUR_BYTES } from "../src/tour";
import { decodeShare, encodeShare } from "../src/link";

const tour = parseTour(manifest);
const stop = tour.stops[0];
describe("guided tours", () => {
  it.each(["", "../code", "/code.ts", "sub/../a", "a\\b"])("rejects unsafe or empty file %s", file => {
    expect(() => parseTour({...tour, stops: [{...stop, file}]})).toThrow();
  });
  it.each([{commit: "main"}, {stops: []}, {stops: [{...stop, start: 0}]}, {stops: [{...stop, end: stop.start - 1}]}, {version: 2}])("checks the manifest", change => {
    expect(() => parseTour({...tour, ...change})).toThrow();
  });
  it("checks manifest size before decoding", () => {
    expect(() => readTour(new Uint8Array(TOUR_BYTES + 1))).toThrow(/256/);
  });
  it("reads inclusive 1-based lines and detects stale ranges or binary data", () => {
    const bytes = new TextEncoder().encode("first\r\nsecond\r\n");
    expect(excerpt(bytes, {...stop, start: 2, end: 2})).toEqual(["second"]);
    expect(() => excerpt(bytes, {...stop, start: 1, end: 3})).toThrow(/2 lines/);
    expect(() => excerpt(new Uint8Array([0]), stop)).toThrow(/text file/);
  });
  it.each(["docs/data.HTML", "diagram.svg", "images/ratio.png"])("round-trips author-supplied visual %s", async file => {
    const visualization = {file, alt: "Job completion times", caption: "Two workers"};
    const withVisual = parseTour({...tour, stops: [{...stop, visualization}]});
    const share = {owner: "a", repo: "b", token: "fixture", createdAt: 1, tour: withVisual};
    expect((await decodeShare(await encodeShare(share, "test"), "test")).tour?.stops[0].visualization).toEqual(visualization);
  });
  it.each(["../diagram.svg", "/diagram.png", "file.js", "file.constructor", "https://example.org/a.html"])("rejects invalid visual path %s", file => {
    expect(() => parseTour({...tour, stops: [{...stop, visualization: {file, alt: "Diagram"}}]})).toThrow();
  });
  it("requires a description and accepts an omitted caption", () => {
    const visual = {file: "fig.htm", alt: "Flow by stage"};
    expect(parseTour({...tour, stops: [{...stop, visualization: visual}]}).stops[0].visualization).toEqual(visual);
    expect(() => parseTour({...tour, stops: [{...stop, visualization: {...visual, alt: " "}}]})).toThrow(/description/);
  });
  it("discovers only manifests under the tour directory", () => {
    expect(isTourPath(".keyhole/tours/intro.json")).toBe(true);
    for (const path of ["intro.json", ".keyhole/tours/a/b.json", ".keyhole/tours/a.md"]) expect(isTourPath(path)).toBe(false);
  });
  it.each([undefined, "tour phrase"])("round-trips embedded tours through share links", async pass => {
    const share = {owner: "example", repo: "demo", token: "test", createdAt: 1, tour};
    expect(await decodeShare(await encodeShare(share, pass), pass)).toEqual(share);
  });
});
