import { describe, expect, it } from "vite-plus/test";

import {
  bringPatchesInLine,
  findStalePatches,
  iosProjectPatchesAreStale,
} from "./patched-packages.mjs";

const lock = (card: string, keyboard = "fff92e5a") => `lockfileVersion: '9.0'

patchedDependencies:
  '@expo/cli@57.1.2': aaaa1111
  expo-widgets@58.0.29: ${card}
  react-native-keyboard-controller@1.23.0: ${keyboard}

importers:
  .:
    dependencies:
      knip@6.53.0: not-a-patch
`;

describe("patched packages before an install", () => {
  it("names each patch the folder holds in another version, or not at all", () => {
    expect(findStalePatches(lock("53bbfac3"), lock("53bbfac3"))).toEqual([]);
    expect(findStalePatches(lock("53bbfac3"), lock("4c511490", "2ed70ef8"))).toEqual([
      "expo-widgets@58.0.29",
      "react-native-keyboard-controller@1.23.0",
    ]);
    expect(findStalePatches(lock("53bbfac3"), "")).toHaveLength(3);
  });

  it("puts them right before the build, and installs nothing when they are", () => {
    let installed = lock("4c511490");
    let installs = 0;
    const folder = {
      readWanted: () => lock("53bbfac3"),
      readInstalled: () => installed,
      install: () => {
        installs += 1;
        installed = lock("53bbfac3");
      },
    };
    expect(bringPatchesInLine(folder)).toEqual(["expo-widgets@58.0.29"]);
    expect(bringPatchesInLine(folder)).toEqual([]);
    expect(installs).toBe(1);
  });

  it("refuses to build when the install did not put them right", () => {
    expect(() =>
      bringPatchesInLine({
        readWanted: () => lock("53bbfac3"),
        readInstalled: () => lock("4c511490"),
        install: () => {},
      }),
    ).toThrow("expo-widgets@58.0.29");
  });

  it("sees an Xcode project that still points at the old copy of a patched package", () => {
    const project = (hash: string, scoped = "aaaa1111") =>
      `path = "../node_modules/.pnpm/expo-widgets@58.0.29_patch_hash=${hash}_fbb24978/node_modules/expo-widgets";
       path = "../node_modules/.pnpm/@expo+cli@57.1.2_patch_hash=${scoped}_00/x"; path = "../node_modules/.pnpm/expo@57.0.1/x";`;
    // pnpm shortens the hash in the folder's name.
    expect(iosProjectPatchesAreStale(lock("53bbfac3ffff"), project("53bbfac3"))).toBe(false);
    expect(iosProjectPatchesAreStale(lock("53bbfac3ffff"), project("4c511490"))).toBe(true);
    expect(iosProjectPatchesAreStale(lock("53bbfac3ffff"), project("53bbfac3", "bbbb"))).toBe(true);
  });
});
