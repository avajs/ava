#!/bin/bash
set -ex

pnpm exec xo
pnpm exec tsc --noEmit
pnpm exec c8 --report=none ava
pnpm exec c8 --report=none --no-clean tap
pnpm exec c8 report
