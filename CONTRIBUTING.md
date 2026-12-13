# Contributing

General guidelines for contributing to node-mapnik

## Coding Conventions

See the [Mapnik guide](https://github.com/mapnik/mapnik/blob/master/docs/contributing.md#coding-conventions).

## Documentation

Please update the inline documentation when adding/editing functionality. All documentation is generated dynamically with [documentationjs](http://documentation.js.org/). Node Mapnik docs are located at mapnik.org/documentation/node-mapnik/.

All documentation is updated on a daily basis if there have been changes to the `master` branch. To view your documentation changes locally:

```bash
npm run docs
python -m SimpleHTTPServer # localhost:8000/documentation/<version>
```

*Note: since mapnik.org has a specific theme for documentationjs, it will look different than viewing locally.*

## Testing

### The tests of the tile server

The tests of the tile server are the Jest files in `greenstand/` (`*.test.js` and `*.spec.js`). The `jest` block of `package.json` sets 3 things:

- Jest runs only the files in `greenstand/`. The files in `test/` are the tests of the Mapnik bindings (`npm test`).
- Jest runs the code as Node.js runs it in production, with no Babel transform. So a `jest.mock()` call does not move to the top of the file: put it before the `require()` of the module that it replaces.
- The test environment is `node`.

Some tests use the native Mapnik module, for example `greenstand/render.test.js`, which renders a real tile. The module is built only in the Docker image, so run the tests there:

```bash
docker build -t tile-server-test .
docker run --rm --network none tile-server-test npm run jest -- --ci
```

The tests have no network in the image: a test may not read a database or an outside service. Use a stub of the PostgreSQL pool, as `greenstand/render.test.js` does.

Outside the image, `npm install --ignore-scripts` and `npm run jest` run the same tests, but each file that loads the native module fails with `Cannot find module '.../lib/binding/mapnik_settings.js'`.

### The end-to-end checks

The Jest tests use a stub of the database, so they do not run the SQL of a tile. The end-to-end checks do: `e2e/run.sh` starts PostgreSQL 17 with PostGIS 3.5 (the versions of production) with the small seed `e2e/seed.sql`, and pgpool 4.2.2 with its query cache on (production reads its database through pgpool). Then it runs the server of the image and requests real tiles of each map mode (all trees, an organization, a planter, a wallet, a timeline, and the routes of the new icons) at several zoom levels:

1. The server reads the database directly.
2. The server reads through pgpool, 2 times with a new server. The second time starts with the query cache of the first time. From the statement log of the database, the script checks that in the second round no statement that pgpool can cache reached the database. So the tile checks of the second round cover tiles made from cached answers. The statements with the hint of `greenstand/sqls/noQueryCache.js` always reach the database.

For each tile, `e2e/check.js` checks the PNG (an icon, or nothing) and the UTF grid (the tree id or the cluster count) at the trees of the seed. A tile that answers HTTP 500, or that shows a tree that the map must not show, fails the check. Run the checks with Docker on the image:

```bash
docker build -t tile-server-test .
bash e2e/run.sh tile-server-test
```

A new SQL table or column that a query reads also needs its place in `e2e/seed.sql`. A new map mode or zoom level path needs a probe in `e2e/check.js`, with a tree that the map must show and a tree that it must not show.

The seed is small, so the checks do not measure the time of a query. Time a changed query on a copy of the production data before the merge.

### The checks of each pull request

Each pull request to `master` or `next` runs the workflow "CI checks" (`.github/workflows/pull-request-ci.yml`). The same checks run after each merge to `master` or `next`. The run after a merge does not block the release: the workflow "Tile Server CI/CD" releases and deploys at the same time. So check the result before the merge.

- **Tests in the image:** the job builds the image from the `Dockerfile`, the same image that ships. In it, it runs the Jest tests, then the end-to-end checks (`e2e/run.sh`), with the commands above. The build takes about 5 minutes; the end-to-end checks take about 1 minute.
- **CI passed:** this job passes only when each job above passes. The branch rule of `master` requires this one check.

The branch rule of `master` blocks the merge of a pull request until "CI passed" passes on its last commit and the pull request is up to date with `master`. A pull request that is behind `master` needs "Update branch" (a button on the page of the pull request), which starts a new run. The first pull request of a new contributor waits until a maintainer approves its run. A push to `master` of a commit that did not pass the check in a pull request fails, and nobody can force-push or delete `master`.

When a check fails, open the run from the checks list of the pull request, and read the log of the failed step. Run the same commands locally, fix the cause, and push again. The new push starts a new run and stops the older run.

### The tests of the Mapnik bindings

In order for any code to be pulled into master it must contain tests for **100%** of all lines. The only lines that are not required to be tested are those that cover extreme cases which can not be tested with regularity, such as race conditions. 

If this case does occur you can put a comment block such as shown below to exclude the lines from test coverage.

```C++
// LCOV_EXCL_START
can_not_reach_code();
// LCOV_EXCL_END
```

## Code scanning

The workflow "CodeQL" (`.github/workflows/codeql.yml`) scans the JavaScript code, the C++ code, the Python code and the workflow files with the default CodeQL queries. CodeQL follows the data through the code, for example from a URL value to a database query or to raw HTML. The workflow runs on each PR to `master`, on `master` after each merge, each week, and by hand. Each language has its own job, for example "Analyze (javascript-typescript)". Each job takes less than 2 minutes. A job fails only when the analysis cannot run; its log shows why.

- **On a PR:** GitHub adds the check "Code scanning results / CodeQL" after the "Analyze" jobs. It fails on a new alert of severity error, critical or high on a line that the PR added or changed. Each new alert shows as a note on its line in the **Files changed** tab. The note names the rule and links to its help. Change the code so that the outside value cannot reach the risky place, or explain in the PR why the alert is wrong. An old alert on a line that the PR did not change does not show on the PR. The check does not block a merge.
- **The first PR of a new contributor:** its workflow runs wait until a maintainer approves them.
- **For maintainers:** the alerts are in the "Security and quality" tab (Code scanning). Only people with write access can see that list; anyone can see the notes on a PR. To dismiss a false alert, open it in that tab, click **Dismiss alert**, and give the reason. Do not post the details of an alert in a public issue or comment: report a real vulnerability privately with the button **Report a vulnerability** in the same tab. To start a scan by hand: the Actions tab (workflow "CodeQL", button "Run workflow"), or `gh workflow run codeql.yml --ref master -R Greenstand/treetracker-tile-server`.

## Releases

A merge to `master` makes a release when its commit messages have the type `fix` or `perf` (a patch version), `feat` (a minor version), a revert (a patch version) or a breaking change (a major version). Other types, for example `ci`, `docs`, `test`, `build` or `chore`, make no release. The workflow "Tile Server CI/CD" (`.github/workflows/build-deploy.yml`) runs semantic-release, which reads the commit messages since the last version tag:

- It pushes the version tag, for example `v4.38.5`, on the merge commit, and creates the GitHub release with its notes. It pushes no commit to `master`, because the branch rule of `master` requires "CI passed" for each new commit.
- So `package.json` on `master` keeps the version `0.0.0-development`. The job "Build and Push Docker Image" writes the released version into `package.json` before the build, so the image and the page `/tiles/` show the released version.
- The notes of each release are on the [GitHub releases page](https://github.com/Greenstand/treetracker-tile-server/releases). `CHANGELOG.md` ends at version 4.38.4.
- A merge to `next` makes a prerelease, for example `4.39.0-next.1`.
- semantic-release pushes the tag before it creates the GitHub release. If the job "Release" fails between the two (for example on an error of the GitHub API), "Re-run failed jobs" builds and deploys the version, but it does not create the missing GitHub release. Then a maintainer creates it: `gh release create v<version> --verify-tag --generate-notes -R Greenstand/treetracker-tile-server` (add `--prerelease` for a version of `next`).

## Deploying

- **Dev:** each release deploys its version to dev. The workflow "Tile Server CI/CD" (`.github/workflows/build-deploy.yml`) does it after the image build. A push with no release deploys nothing.
- **Production and test:** a maintainer starts the workflow "Deploy to Production Env" (`deploy-prod.yml`) or "Deploy to Test Env" (`deploy-test.yml`) by hand: the Actions tab (button "Run workflow"), or `gh workflow run deploy-prod.yml --ref master -f git-tag=<version tag> -R Greenstand/treetracker-tile-server`. The input `git-tag` is the version tag with the leading `v`, for example `v4.38.0`. The workflow deploys the manifests of that tag with the image of that version. For a value that is not a version tag, it stops at its first step. For a version tag that does not exist, it stops at the checkout.

## Changing a workflow

A PR that changes a file in `.github/workflows` has two rules:

- **Pinned actions:** each `uses:` line needs the full commit SHA of the action, with the version in a comment, for example `uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0`. GitHub fails a run that uses an action without a full SHA. To find the SHA of a version: `gh api repos/<owner>/<repo>/commits/<tag> --jq .sha`, for example `gh api repos/actions/checkout/commits/v4.4.0 --jq .sha`. For an action in a folder of a repo, such as `github/codeql-action/init`, use the repo (`github/codeql-action`).
- **Token permissions:** each workflow has a top-level `permissions` block with `contents: read`. A job that must write (for example, a comment on a PR) gets only the access that it needs, in its own `permissions` block. Without a `permissions` block, the token of a workflow can only read the repo.

## Developing / Pre-release

Create a milestone for the next release on github. If all anticipated changes are back compatible then a `patch` release is in order. If minor API changes are needed then a `minor` release is in order. And a `major` bump is warranted if a new Mapnik major version is dependent upon or major API changes are needed.

Assign tickets and pull requests you are working to the milestone you created.

## Releasing

To release a new node-mapnik version:

### Create a branch and publish binaries

**1)** Create a branch for your work

**2)** Updating the Mapnik SDK used for binaries

If your node-mapnik release requires a new Mapnik version, then a new Mapnik SDK would need to be published first.

To get a new Mapnik SDK published for Unix:

  - The Mapnik master branch must be production ready.
  - Or you can build an SDK from a testing branch. In this case the `MAPNIK_BRANCH` value [here](https://github.com/mapnik/mapnik-packaging/blob/master/.travis.yml#L8) can be edited.
  - Next you would commit to the `mapnik-packaging` repo with the message of `-m "[publish]"`.
  - Watch the end of the travis logs to get the url of the new SDK (https://travis-ci.org/mapnik/mapnik-packaging/builds/47075304#L4362)

Then, back at node-mapnik, take the new SDK version (which is generated by `git describe` and add it to the `MAPNIK_GIT` variable in the `.travis.yml`.

To get a new Mapnik SDK published for Windows:

  - The scripts at https://github.com/BergWerkGIS/mapnik-dependencies are used
  - They do not run fast enough to work on appveyor so we plan AWS automation to get this working.
  - In the meantime ping @BergWerkGIS to run them and provide a new SDK.

Then, back at node-mapnik, take the new SDK version (which is generated by `git describe` and add it to the `MAPNIK_GIT` variable in the `appveyor.yml`.

**3)** Make sure all tests are passing on travis and appveyor for your branch. Check the links at https://github.com/mapnik/node-mapnik/blob/master/README.md#node-mapnik.

**4)** Within your branch edit the `version` value in `package.json` to something unique that will not clash with existing released versions. For example if the current release (check this via https://github.com/mapnik/node-mapnik/releases) is `3.1.4` then you could rename your `version` to `3.1.5-alpha` or `3.1.5-branchname`.

**5)** Commit the new version and publish binaries

Do this like:

```sh
git commit package.json -m "bump to v3.1.5-alpha [publish binary]"
```

What if you already committed the `package.json` bump and you have no changes to commit but want to publish binaries. In this case you can do:

```sh
git commit --allow-empty -m "[publish binary]"
```

If you need to republish binaries you can do this with the command below, however this should not be a common thing for you to do!

```sh
git commit --allow-empty -m "[republish binary]"
```

Note: NEVER republish binaries for an existing released version.

**6)** Test your binaries

Lots of ways to do this of course. Just updating a single dependency of node-mapnik is a good place to start: https://www.npmjs.com/browse/depended/mapnik

But the ideal way is to test a lot at once: enter mapnik-swoop.

### mapnik-swoop

Head over to https://github.com/mapbox/mapnik-swoop. Install it and run it [like so](https://github.com/mapbox/mapnik-swoop#installing) after ensuring that it is pointed at your upcoming node-mapnik version.

Ensure that all tests are passing and no dupes are reported. Only ignore failing tests for dependencies if you can confirm with the downstream maintainers of the modules that those tests are okay to fail and unrelated to your node-mapnik changes. You can check [recent builds](https://travis-ci.org/mapbox/mapnik-swoop/builds) to see if all builds were green and passing before your change. If they were red and failing before then try to resolve those issues before testing your new node-mapnik version.

**7)** Official release

An official release requires:

 - Updating the CHANGELOG.md
 - Publishing new binaries for a non-alpha version like `3.1.5`. So you'd want to merge your branch and then edit the `version` value in package.json back to a decent value for release.
 - Create a github tag like `git tag --annotate v3.1.5 -m "v3.1.5"`
 - Push new tags `git push --tags`
 - Optional: Test mapnik-swoop again for your new tagged version
 - Ensure you have a clean checkout (no extra files in your check that are not known by git). You need to be careful, for instance, to avoid a large accidental file being packaged by npm. You can get a view of what npm will publish by running `make testpack`
 - Fully rebuild and ensure install from binary works: `make clean && npm install --fallback-to-build=false`
 - Then publish the module to npm repositories by running `npm publish`
