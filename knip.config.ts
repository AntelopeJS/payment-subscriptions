import { antelopeKnipConfig } from "@antelopejs/tooling-configs/knip";

export default antelopeKnipConfig({
  entry: ["test/payment-provider/index.js", "test/boot-probe/index.js"],
  ignoreBinaries: ["ajs"],
  ignoreDependencies: ["@types/tmp"],
});
