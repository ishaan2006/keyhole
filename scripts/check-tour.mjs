import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { readTour, excerpt, SOURCE_BYTES, VISUAL_BYTES } from "../src/tour.ts";

try {
  const [manifest, repo = "."] = process.argv.slice(2);
  if (!manifest) throw new Error("Usage: npm run tour:check -- manifest.json [repository-directory]");
  const tour = readTour(readFileSync(manifest));
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], {maxBuffer: SOURCE_BYTES + 1024});
  if (git("cat-file", "-t", tour.commit).toString().trim() !== "commit") throw new Error("Expected a commit object.");
  for (const [i, stop] of tour.stops.entries()) {
    try {
      const object = tour.commit + ":" + stop.file;
      if (Number(git("cat-file", "-s", object)) > SOURCE_BYTES) throw new Error("File exceeds the source size limit.");
      excerpt(git("cat-file", "blob", object), stop);
      if (stop.visualization) {
        const visual = tour.commit + ":" + stop.visualization.file;
        if (git("cat-file", "-t", visual).toString().trim() !== "blob") throw new Error(`${stop.visualization.file} must be a file.`);
        if (Number(git("cat-file", "-s", visual)) > VISUAL_BYTES) throw new Error(`${stop.visualization.file} exceeds 10 MiB.`);
      }
    } catch (error) {
      throw new Error(`Stop ${i + 1} (${stop.file}): ${error.message}`);
    }
  }
  console.log(`Valid tour: ${tour.title} (${tour.stops.length} stops at ${tour.commit.slice(0, 7)})`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
