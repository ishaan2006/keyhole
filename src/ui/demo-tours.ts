import { parseTour } from "../tour";

const manifests = import.meta.glob("../../.keyhole/tours/*.json", {eager: true, import: "default"});
export const demoTours = Object.entries(manifests).map(([path, raw]) => {
  const filename = path.split("/").pop()!;
  return {tour: parseTour(raw), href: "#/demo/" + encodeURIComponent(filename)};
});
