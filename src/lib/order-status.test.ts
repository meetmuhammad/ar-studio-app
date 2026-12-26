/**
 * Locks the "only an admin marks an order Delivered" rule (src/lib/order-status.ts).
 * Run: node --import tsx --test src/lib/order-status.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deliveredForbidden } from './order-status'

test('admin may always set Delivered', () => {
  assert.equal(deliveredForbidden('admin', 'Delivered'), false)
  assert.equal(deliveredForbidden('admin', 'Delivered', 'In Process'), false)
})

test('staff may not create or move an order to Delivered', () => {
  assert.equal(deliveredForbidden('staff', 'Delivered'), true)
  assert.equal(deliveredForbidden('staff', 'Delivered', null), true)
  assert.equal(deliveredForbidden('staff', 'Delivered', 'In Process'), true)
  assert.equal(deliveredForbidden('staff', 'Delivered', 'Cancelled'), true)
})

test('staff may keep an already Delivered order Delivered, or move it away', () => {
  assert.equal(deliveredForbidden('staff', 'Delivered', 'Delivered'), false)
  assert.equal(deliveredForbidden('staff', 'In Process', 'Delivered'), false)
})

test('staff may use every other status, or leave status unchanged', () => {
  assert.equal(deliveredForbidden('staff', 'In Process'), false)
  assert.equal(deliveredForbidden('staff', 'Cancelled', 'In Process'), false)
  assert.equal(deliveredForbidden('staff', undefined, 'In Process'), false)
})

test('an unknown role is treated like staff', () => {
  assert.equal(deliveredForbidden(undefined, 'Delivered'), true)
  assert.equal(deliveredForbidden(null, 'Delivered', 'In Process'), true)
})
