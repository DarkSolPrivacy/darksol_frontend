import test from 'node:test'
import assert from 'node:assert/strict'
import { claimNewVisitorCount, isNewVisitor, markVisited } from '../src/send-settings.js'

function memoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial))
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, String(value)),
  }
}

test('isNewVisitor treats fresh storage and mount-written keys as new', () => {
  assert.equal(isNewVisitor(memoryStorage()), true)
  const mountedOnly = memoryStorage({
    'darksol:send-settings:v1': '{"mode":"auto"}',
    'darksol:pending-payments:v1': '[]',
  })
  assert.equal(isNewVisitor(mountedOnly), true)
})

test('markVisited and prior onboarding/wallet flags mark the visitor as returning', () => {
  const storage = memoryStorage()
  markVisited(storage)
  assert.equal(storage.getItem('darksol:interacted:v1'), '1')
  assert.equal(isNewVisitor(storage), false)
  assert.equal(isNewVisitor(memoryStorage({ 'darksol:onboarded:v2': '1' })), false)
  assert.equal(isNewVisitor(memoryStorage({ 'darksol:wallet:v1': 'Phantom' })), false)
})

test('storage access errors degrade safely in private browsing', () => {
  const broken = {
    getItem() { throw new Error('blocked') },
    setItem() { throw new Error('blocked') },
  }
  assert.equal(isNewVisitor(broken), true)
  assert.doesNotThrow(() => markVisited(broken))
  assert.equal(claimNewVisitorCount(broken), false)
})

test('claimNewVisitorCount fires once per new browser without ending demo state', () => {
  const fresh = memoryStorage()
  assert.equal(claimNewVisitorCount(fresh), true)
  assert.equal(fresh.getItem('darksol:visitor-counted:v1'), '1')
  assert.equal(claimNewVisitorCount(fresh), false)
  assert.equal(isNewVisitor(fresh), true)

  for (const key of ['darksol:interacted:v1', 'darksol:onboarded:v2', 'darksol:wallet:v1']) {
    const returning = memoryStorage({ [key]: '1' })
    assert.equal(claimNewVisitorCount(returning), false)
    assert.equal(returning.getItem('darksol:visitor-counted:v1'), null)
  }
})
