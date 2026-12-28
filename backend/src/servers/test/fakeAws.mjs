#!/usr/bin/env node
// Stands in for the program of AWS: `configure list-profiles` and `eks update-kubeconfig`. A cluster "ended-…" has a sign-in that ran out.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const of = (name) => args[args.indexOf(name) + 1];
const fail = (text) => {
  process.stderr.write(`${text}\n`);
  process.exit(255);
};
if (args[0] === "configure") console.log("shop-live\ndata-tools");
else if (args[0] === "eks" && args[1] === "update-kubeconfig") {
  const name = of("--name");
  if (name.startsWith("ended-")) fail("Error when retrieving token from sso: Token has expired and refresh failed");
  if (name.startsWith("no-")) fail(`An error occurred (ResourceNotFoundException) when calling the DescribeCluster operation: No cluster found for name: ${name}.`);
  const context = `arn:aws:eks:${of("--region")}:777788889999:cluster/${name}`;
  // Not YAML: the fake kubectl reads one name a line.
  appendFileSync(of("--kubeconfig"), `${context}\n`);
  const world = JSON.parse(readFileSync(process.env.FAKE_KUBECTL, "utf8"));
  world.contexts.push({ name: context, cluster: name, ...(args.includes("--profile") && { profile: of("--profile") }) });
  writeFileSync(process.env.FAKE_KUBECTL, JSON.stringify(world, null, 2));
  console.log(`Added new context ${context} to ${of("--kubeconfig")}`);
} else fail(`fake aws does not know: ${args.join(" ")}`);
