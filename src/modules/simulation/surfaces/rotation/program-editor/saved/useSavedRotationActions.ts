/*
  Author: Runor Ewhro
  description: the saved rotation list's actions: copy, cut, paste, duplicate and delete.
*/

import { useCallback, type Dispatch, type RefObject, type SetStateAction } from 'react'
import { useAppStore } from '@/application/state'
import type { SavedRotation } from '@/domain/entities/inventoryStorage'
import type { useConfirm } from '@/shared/hooks/useConfirmation'
import { useTstStr } from '@/shared/util/toastStore'
import { makeSavedRotClip, readRotClip, writeRotClip } from '../../shared/rotationClipboard'

export function useSavedRotationActions({ selectedSavedEntry, setSavedSelId, setCompareIds, exitSavedSelection, confirm }: {
  selectedSavedEntry: SavedRotation | null
  setSavedSelId: Dispatch<SetStateAction<string | null>>
  setCompareIds: Dispatch<SetStateAction<string[]>>
  exitSavedSelection: RefObject<() => void>
  confirm: ReturnType<typeof useConfirm>['confirm']
}) {
  const addInvRot = useAppStore(state => state.addInvRot)
  const rmInvRot = useAppStore(state => state.rmInvRot)
  const showToast = useTstStr(state => state.show)
  const duplicateSavedEntries = useCallback((entries: readonly SavedRotation[]) => {
    const duplicates: SavedRotation[] = []
    for (const entry of entries) {
      const duplicate = addInvRot({
        name: entry.name,
        duration: entry.duration,
        note: entry.note,
        scenario: entry.scenario,
      })
      if (duplicate) duplicates.push(duplicate)
    }
    return duplicates
  }, [addInvRot])

  const copySavedEntries = useCallback(async (
    entries: readonly SavedRotation[],
    announce = true,
  ) => {
    const payload = makeSavedRotClip(entries)
    if (!payload) return false

    const wrote = await writeRotClip(payload)
    if (!wrote) {
      showToast({ content: 'Clipboard write failed.', variant: 'error', duration: 3000 })
      return false
    }

    if (announce) {
      showToast({
        content: entries.length === 1
          ? `Copied "${entries[0]!.name}".`
          : `Copied ${entries.length} saved rotations.`,
        variant: 'success',
        duration: 2200,
      })
    }
    return true
  }, [showToast])

  const pasteSavedEntries = useCallback(async () => {
    const payload = await readRotClip()
    const entries = payload?.savedEntries ?? []
    if (entries.length === 0) {
      showToast({
        content: 'Clipboard does not contain a saved rotation.',
        variant: 'warning',
        duration: 3200,
      })
      return
    }

    const duplicates = duplicateSavedEntries(entries)
    const last = duplicates.at(-1)
    if (last) setSavedSelId(last.id)
    showToast({
      content: `${duplicates.length === 1 ? `Pasted "${duplicates[0]!.name}"` : `Pasted ${duplicates.length} saved rotations`}.`,
      variant: 'success',
      duration: 2400,
    })
  }, [duplicateSavedEntries, setSavedSelId, showToast])

  // delete the entries and clear them from the open entry, the comparison and the selection
  const removeEntries = useCallback((entries: readonly SavedRotation[]) => {
    const removed = new Set(entries.map(entry => entry.id))
    for (const entry of entries) rmInvRot(entry.id)
    setCompareIds(current => current.filter(id => !removed.has(id)))
    setSavedSelId(current => current && removed.has(current) ? null : current)
    exitSavedSelection.current()
  }, [exitSavedSelection, rmInvRot, setCompareIds, setSavedSelId])

  const deleteSavedEntries = useCallback((entries: readonly SavedRotation[]) => {
    if (entries.length === 0) return

    confirm({
      title: 'Delete saved rotation?',
      message: entries.length === 1
        ? `Delete "${entries[0]!.name}" from your saved rotations? This cannot be undone.`
        : `Delete ${entries.length} saved rotations? This cannot be undone.`,
      confirmLabel: 'Delete',
      variant: 'danger',
      onConfirm: () => {
        removeEntries(entries)
        showToast({
          content: entries.length === 1
            ? `Deleted "${entries[0]!.name}".`
            : `Deleted ${entries.length} saved rotations.`,
          variant: 'success',
          duration: 2400,
        })
      },
    })
  }, [confirm, removeEntries, showToast])

  // ask to delete the entries only after the clipboard write succeeds
  const cutSavedEntries = useCallback(async (entries: readonly SavedRotation[]) => {
    if (entries.length === 0) return
    const wrote = await copySavedEntries(entries, false)
    if (!wrote) return

    confirm({
      title: 'Cut saved rotation?',
      message: entries.length === 1
        ? `Delete "${entries[0]!.name}" after copying it?`
        : `Delete ${entries.length} saved rotations after copying them?`,
      confirmLabel: 'Delete',
      variant: 'danger',
      onConfirm: () => {
        removeEntries(entries)
        showToast({
          content: entries.length === 1
            ? `Cut "${entries[0]!.name}".`
            : `Cut ${entries.length} saved rotations.`,
          variant: 'success',
          duration: 2400,
        })
      },
    })
  }, [confirm, copySavedEntries, removeEntries, showToast])

  const duplicateSavedRotation = useCallback(() => {
    if (!selectedSavedEntry) return
    const duplicate = duplicateSavedEntries([selectedSavedEntry])[0]
    if (!duplicate) return

    setSavedSelId(duplicate.id)
    showToast({
      content: `Duplicated "${selectedSavedEntry.name}".`,
      variant: 'success',
      duration: 2400,
    })
  }, [duplicateSavedEntries, selectedSavedEntry, setSavedSelId, showToast])

  const deleteSavedRotation = useCallback(() => {
    if (!selectedSavedEntry) return
    deleteSavedEntries([selectedSavedEntry])
  }, [deleteSavedEntries, selectedSavedEntry])

  return { duplicateSavedEntries, copySavedEntries, pasteSavedEntries, deleteSavedEntries, cutSavedEntries,
    duplicateSavedRotation, deleteSavedRotation }
}
