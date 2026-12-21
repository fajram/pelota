import test from 'node:test'
import assert from 'node:assert/strict'
import { planBranch, branchPath } from '../src/branch.ts'

const root = { id: 'root', position: { x: 0, y: 320 }, parents: [] }
const leaf = { id: 'a', position: { x: 224, y: 320 }, parents: ['root'] }

test('branches grow evenly around a parent', () => {
  const { position, moves } = planBranch(root, [root, leaf])
  assert.deepEqual(moves.get('a'), { x: 224, y: 228 })
  assert.equal(position.y, 412)
  const third = planBranch(root, [root, { ...leaf, position: moves.get('a') }, { ...leaf, id: 'b', position }])
  assert.deepEqual([...third.moves.values(), third.position].map(p => p.y), [136, 320, 504])
})

test('pinned, moved, shared, obstructed and nested notes stay put', () => {
  for (const cards of [[{ ...leaf, pinned: true }], [{ ...leaf, position: { x: 230, y: 320 } }],
    [{ ...leaf, parents: ['root', 'other'] }], [leaf, { id: 'block', position: { x: 224, y: 120 }, parents: [] }],
    [leaf, { id: 'child', position: { x: 448, y: 320 }, parents: ['a'] }]]) {
    assert.equal(planBranch(root, [root, ...cards]).moves.size, 0)
  }
})

test('offset children share a stem and reach both edges at any zoom', () => {
  const siblings = [{ x: 200, y: 100 }, { x: 240, y: 400 }]
  for (const b of siblings) {
    const d = branchPath({ x: 0, y: 0 }, b, 160, siblings)
    assert.ok(d.startsWith('M160,80 L164,80 Q180,80 180,96'))
    assert.ok(d.endsWith(`L${b.x},${b.y + 80}`))
  }
  assert.equal(branchPath({ x: 112, y: 0 }, { x: 0, y: 0 }, 80), 'M112,40 L80,40')
  assert.equal(branchPath({ x: 0, y: 0 }, { x: 0, y: 200 }, 160), 'M80,160 L80,200')
})

test('a nearly aligned child shares its first bend with a distant sibling', () => {
  const siblings = [{ x: 240, y: 12 }, { x: 224, y: 184 }]
  for (const b of siblings) {
    assert.ok(branchPath({ x: 0, y: 0 }, b, 160, siblings).startsWith('M160,80 L186,80 Q192,80 192,86'))
  }
})

import { branchOrigins, branchTree, treeLayout } from '../src/branchTree.ts'

const note = (id, branchFrom, y, pinned = false) => ({
  id, type: 'idea', parentId: 'board', data: { branchFrom, pinned }, position: { x: 20, y },
})

test('branch traversal stops at shared and pinned children and survives a cycle', () => {
  const tree = branchTree([note('root', 'b', 320), note('a', 'root', 120), note('b', 'a', 120),
    note('p', 'root', 220, true), note('s', ['root', 'b'], 350), note('other', 's', 120)], 'root')
  assert.deepEqual([...branchOrigins(tree).keys()], ['root', 'a', 'b'])
})

test('tidy uses ordered leaf rows, anchors the parent and clears obstacles', () => {
  const tree = branchTree([note('root', undefined, 320), note('b', 'root', 420), note('a', 'root', 220),
    note('c', 'a', 52), note('d', 'a', 150)], 'root')
  const at = treeLayout(tree, [])
  assert.equal(at.has('root'), false)
  assert.equal((at.get('a').y + at.get('b').y) / 2, 320)
  assert.equal(at.get('d').y - at.get('c').y, 184)
  assert.equal(at.get('c').x - at.get('a').x, 224)
  const avoided = treeLayout(tree, [{ position: { x: 244, y: 220 }, width: 160, height: 160 }])
  assert.ok(avoided.get('a').y >= 404)
  assert.ok(avoided.get('b').y > avoided.get('a').y)
})

test('deep branches can move and tidy without overflowing the call stack', () => {
  const nodes = Array.from({ length: 10000 }, (_, i) => note(String(i), String(i - 1), 100))
  const tree = branchTree(nodes, '0')
  assert.equal(branchOrigins(tree).size, nodes.length)
  const at = treeLayout(tree, [])
  assert.deepEqual(at.get('9999'), { x: 20 + 9999 * 224, y: 100 })
})

test('overlapping children spread out without crossing the header or a pinned card', () => {
  const nodes = Array.from({ length: 300 }, (_, i) => note(String(i), 'root', 52))
  const tree = branchTree([note('root', undefined, 52), ...nodes], 'root')
  const at = treeLayout(tree, [{ position: { x: 244, y: 52 }, width: 160, height: 160 }])
  assert.equal(at.size, nodes.length)
  assert.equal(at.get('0').y, 236)
  for (let i = 1; i < nodes.length; i++) assert.equal(at.get(String(i)).y - at.get(String(i - 1)).y, 184)
})
