# Third-party notices

AgenZer has no Node.js runtime dependencies. The local JavaScript Debugger and Engine client use the Node.js standard library.

The optional ScopeOracle runtime uses the separately maintained ScopeOracle repository and its pinned environment specification at `apps/engine/tools/requirements-scopeoracle-mlx.txt`. Those Python packages are not bundled or installed by AgenZer. Their names and versions are recorded in that file; each package retains its own upstream license and notices.

ScopeJudge data, Observer caches, downloaded model weights, and ScopeOracle checkpoints are not included in the AgenZer source package. They remain subject to their source repository's licenses and redistribution terms. Factory registry/checkpoint outputs under `artifacts/` are local experimental artifacts and are excluded from source control and package metadata.

Codex CLI is a separate third-party application and is not bundled by AgenZer. Install it from its official distribution and review its own terms.
