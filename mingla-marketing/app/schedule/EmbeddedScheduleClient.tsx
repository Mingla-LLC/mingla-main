'use client'

// #4640: keep the approved in-form presentation in the form's lazy island.
// The canonical ScheduleClient still owns availability, validation and booking;
// this adapter supplies only the embedded view so the existing standalone
// creator and local routes do not download Host-form-only UI.
import { ScheduleClient, type ScheduleClientProps } from './ScheduleClient'
import { EmbeddedScheduleState } from './EmbeddedScheduleState'

export function EmbeddedScheduleClient(props: Omit<ScheduleClientProps, 'embeddedState'>) {
  return <ScheduleClient {...props} embedded embeddedState={EmbeddedScheduleState} />
}
