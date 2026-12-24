import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRemote, repoKey } from "./remote.ts";

test("every way to write a repo's address gives the same repo", () => {
  for (const url of [
    "git@github.com:acme/web.app.git",
    "https://github.com/acme/web.app",
    "https://github.com/acme/web.app.git/",
    "https://user:secret@github.com/acme/web.app.git",
    "ssh://git@github.com/acme/web.app.git",
    "ssh://git@github.com:22/acme/web.app.git",
    "git@github-work:acme/web.app.git",
    "git@me-work:acme/web.app.git",
    "ssh://git@me-work/acme/web.app.git",
    "git@GitHub.com:acme/web.app.git\n",
  ]) assert.deepEqual(parseRemote(url), { host: "github.com", owner: "acme", name: "web.app" }, url);
});

test("other hosts keep their name; a folder is no repo on GitHub", () => {
  assert.equal(parseRemote("git@github.acme.com:a/b.git", ["github.com", "github.acme.com"])?.host, "github.acme.com");
  assert.equal(parseRemote("git@gitlab.com:a/b.git")?.host, "gitlab.com");
  for (const host of ["gitlab-work", "localhost", "git.acme.com"]) assert.equal(parseRemote(`git@${host}:a/b.git`)?.host, host);
  assert.equal(parseRemote("http://intranet/a/b.git")?.host, "intranet");
  for (const url of ["/srv/repos/web.git", "../web", "file:///srv/a/b.git", ""]) assert.equal(parseRemote(url), null, url);
  assert.equal(repoKey({ host: "github.com", owner: "Acme", name: "Web" }), "github.com/acme/web");
});
