'use client'

// #4640: this island belongs only to public forms. Keeping it out of the
// shared site-block island registry prevents form-only scheduling UI from
// changing unrelated page budgets.
import dynamic from 'next/dynamic'

export const EmbeddedScheduleIsland = dynamic(() => import('@/app/schedule/EmbeddedScheduleClient').then((module) => module.EmbeddedScheduleClient))
