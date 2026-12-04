// What may be carried past a spec's review unresolved, and what a person is
// advised to do about a finding a fixer was handed and did not address. Both are
// decided here and only here: `gates.mjs evaluate` asks the plan-branch question
// of this module, and the driver's fixer table asks the rest.
import { planBranchOf } from "./plan-route.mjs";
import { isPullRequestFinding } from "../collect-findings.mjs";
import { isFixUnitId } from "./whole-plan.mjs";

/**
 * Whether this state confirms that its pull request merges into this plan's own
 * plan branch. Read off the state alone, and each part of it was frozen when the
 * spec began: the base its pull request targets is exactly `planBranchOf(slug)`,
 * and the plan route recorded beside it names that same branch. Neither is
 * enough on its own. The base cannot say it, because a repository whose base
 * branch is itself called `plan/<slug>` records that very base on a train that
 * goes straight to it; and the configuration cannot say it, because it can
 * change under a spec already running. So every part has to be there and agree —
 * anything missing, empty or naming another branch counts as straight to the
 * base. The configured base as it is now is compared as well, and can only make
 * the answer no.
 */
export function onPlanBranch(state, config) {
  const isBranchName = (value) => typeof value === "string" && value.length > 0;
  return isBranchName(state.slug)
    && state.base === planBranchOf(state.slug)
    && state.planRouteBranch === state.base
    && !(isBranchName(config?.base) && state.base === config.base);
}

/**
 * Whether `mergeWithOpenFindings` applies to this spec: on, and on its plan's
 * own branch, and not a whole-plan fix unit, which no setting lets merge with a
 * finding open. The one place the setting is read, for the driver and the gates
 * alike.
 */
export function mergesWithOpenFindings(state, config) {
  return Boolean(config?.mergeWithOpenFindings) && !isFixUnitId(state.spec) && onPlanBranch(state, config);
}

/** Whether the ship carries on this spec's behalf: `carry` is on, or the setting stands in for it. */
export const carrying = (state, config) => config?.carry === true || mergesWithOpenFindings(state, config);

/**
 * Whether any spec not yet merged depends on `unit`, directly or through other
 * specs, by their `dependsOn`; on the dependency unit, which every spec waits
 * for, any spec not yet merged does. `merged` is the set of merged spec ids.
 */
export function awaitedByUnmerged(unit, specs, merged) {
  if (unit.dependencyUnit === true) return specs.some((spec) => !merged.has(spec.id));
  const id = unit.id;
  const dependants = new Set();
  for (let grew = true; grew;) {
    grew = false;
    for (const spec of specs) {
      if (spec.id === id || dependants.has(spec.id)) continue;
      if ((spec.dependsOn ?? []).some((dep) => dep === id || dependants.has(dep))) {
        dependants.add(spec.id);
        grew = true;
      }
    }
  }
  return [...dependants].some((dependant) => !merged.has(dependant));
}

/**
 * Why `finding`, open on `spec`, may not be carried, said to a person; null
 * when it may. Never off the plan branch, never inside a fix unit (unless it is
 * about the pull request or the commit history, which merge disclosed), never
 * `blocking`, never one marked `trustClaim`; and a `major` code finding only when
 * nothing unmerged waits on the spec, because a spec built on top of it would
 * build on the defect — a rule `mergeWithOpenFindings` waives.
 *
 * A `trustClaim` finding says text a person reads misstates how their data is
 * protected, or that the documents its claims must trace to could not be
 * reached. Carried, it would merge unasked and surface only as a line under the
 * plan's Risk, which is exactly how one such claim shipped; so it waits for a
 * person, whatever its scope and whatever `mergeWithOpenFindings` says.
 */
export function carryRefusal(finding, { spec, state, config, specs, merged }) {
  if (!onPlanBranch(state, config)) return "it does not merge into a plan branch";
  const disclosed = isPullRequestFinding(finding) && finding.severity !== "blocking";
  if (spec.fixUnit && !disclosed) return "a whole-plan fix never merges with a finding open";
  if (finding.severity === "blocking") return "it is blocking, and nothing blocking merges unresolved";
  if (finding.trustClaim === true) return "it says text a person reads misstates how their data is protected, or that its claims could not be checked, and nothing like that merges unresolved";
  if (finding.severity === "major" && !isPullRequestFinding(finding) && !mergesWithOpenFindings(state, config) && awaitedByUnmerged(spec, specs, merged)) {
    return "it is a major finding in the code, and a spec not yet merged depends on this one";
  }
  return null;
}

export const carryEligible = (finding, facts) => carryRefusal(finding, facts) === null;

/**
 * The advice for one row of a fixer's table: null for a finding the re-check
 * found addressed, otherwise the first that applies. `accept` is advice to a
 * person and never something the driver does.
 */
export function recommendation(finding, { addressed, goalConflict, eligible, carry }) {
  if (addressed) return null;
  if (goalConflict) return "re-plan";
  if (finding.severity === "blocking") return "needs a person";
  if (eligible) return carry ? "carry" : "accept";
  if (finding.severity === "minor" || finding.severity === "nit") return "accept";
  return "needs a person";
}
