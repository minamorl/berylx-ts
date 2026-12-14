# Changelog

## [0.6.0](https://github.com/minamorl/berylx-ts/compare/v0.5.0...v0.6.0) (2026-12-14)


### Features

* add composable retry and throttling combinators ([#19](https://github.com/minamorl/berylx-ts/issues/19)) ([f594bb4](https://github.com/minamorl/berylx-ts/commit/f594bb4503175904039c0a0385f2c3398fea23da))

## [0.5.0](https://github.com/minamorl/berylx-ts/compare/v0.4.0...v0.5.0) (2026-12-03)


### ⚠ BREAKING CHANGES

* Focus.put with a new key widens the state type; then passes the previous output type as the next input type.
* Task<S> becomes Task<S, R> with no default; perform(tag, payload) is removed. Effects are typed values.

### Features

* per-node worker limits for parallel branches ([#14](https://github.com/minamorl/berylx-ts/issues/14)) ([afbd10e](https://github.com/minamorl/berylx-ts/commit/afbd10e1691d205e183269d795fed00c275ac306))
* type Task by input and output state, and make effects typed values ([#17](https://github.com/minamorl/berylx-ts/issues/17)) ([74b91d1](https://github.com/minamorl/berylx-ts/commit/74b91d19808158a10bf7a7eabb008ddf98fc1d9d))
* widen state on put and thread outputs through then ([#18](https://github.com/minamorl/berylx-ts/issues/18)) ([1999303](https://github.com/minamorl/berylx-ts/commit/199930382ea56f266718e11b96daf760f0d83ee8))

## [0.4.0](https://github.com/minamorl/berylx-ts/compare/v0.3.1...v0.4.0) (2026-10-08)


### Features

* add browser-safe ./browser entry ([bff73ff](https://github.com/minamorl/berylx-ts/commit/bff73ff2f08fd6528b5a8d60539e4be40f58b405))
* add Timeline execution layer ([#10](https://github.com/minamorl/berylx-ts/issues/10)) ([5fb3dad](https://github.com/minamorl/berylx-ts/commit/5fb3dada0d1aa0524eaed6137c571c28d8af0c1d))
* bound Root history with a historyLimit option ([39c187e](https://github.com/minamorl/berylx-ts/commit/39c187ea7d7a019362ac9f0f830ba67da89c345b))

## [0.3.1](https://github.com/minamorl/berylx-ts/compare/v0.3.0...v0.3.1) (2026-09-23)


### Bug Fixes

* report the package version from VERSION ([#8](https://github.com/minamorl/berylx-ts/issues/8)) ([22933e4](https://github.com/minamorl/berylx-ts/commit/22933e4089b265e4cf412c24edc6b5bb7df0b6cd))

## 0.3.0 (2026-09-08)


### ⚠ BREAKING CHANGES

* **parallel:** incompatible updates to the same path used to let the right side silently win; they now produce a merge_conflict Err. As the default for transactional workflows, an explicit failure is preferred over the silent loss of committed state. If you need right-wins behavior, select it explicitly with .reduce(Merge.deep()).

### Features

* berylx-ts v0.2.0 — Ruby berylx TS port + full darkcore substrate + phase3 (async task / toMermaid / attachRoot) ([74769ac](https://github.com/minamorl/berylx-ts/commit/74769ac805841d356bc49b8a60ac9eed263560fa))
* **ci:** automate releases and rewrite documentation in English ([#4](https://github.com/minamorl/berylx-ts/issues/4)) ([e55dd61](https://github.com/minamorl/berylx-ts/commit/e55dd611e584142930dace4f4198afe8a01d103c))
* **types:** type Focus by its state type S and its path P ([76ab854](https://github.com/minamorl/berylx-ts/commit/76ab854840c106ac437fa16e3d686e03bf6877e3))


### Bug Fixes

* **parallel:** switch the default reducer to Merge.strict, a three-way join ([272cf51](https://github.com/minamorl/berylx-ts/commit/272cf51b53fb52c00f4b3caa18a4f2579e2ba024))
