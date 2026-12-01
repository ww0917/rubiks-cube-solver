# Rubik's Cube solver

A Kociemba two-phase solver for make.fun's "Build the best Rubik's Cube solver"
bounty: https://make.fun/bounty/rubiks-cube-solver-01-run-20261129

`main.ts` (Node 22, stdlib only, no network) reads the ten cubes of a set from
`/input/i001..i010/cube.txt` and writes a move string for each to
`/output/i001..i010/solution.txt`, in the half-turn metric.

How it works: the cube is held in cubie form (corner/edge permutation and
orientation). Phase 1 drives it into the subgroup G1 — corners and edges
oriented, E-slice edges in the slice — using the coordinates twist, flip and
slice with pruning tables (slice,twist) and (slice,flip). Phase 2 solves inside
G1 using corner permutation, U/D-edge permutation and slice permutation with
pruning tables (corner,slice) and (U/D edges). All move and pruning tables are
generated at startup by breadth-first search from the solved cube. The search
runs the phase-1 depth upward and, at each depth, tries the shortest phase-2
completion; the best total length found bounds the rest of the search. Every
search is cut off by a fixed node budget, never by the wall clock, so the two
executions of a set produce byte-identical outputs.

Practice set: 16–22 moves per cube (mean 19.9), about 5 s for the whole set on
this machine — against the house two-phase baseline's 21–22 moves.
