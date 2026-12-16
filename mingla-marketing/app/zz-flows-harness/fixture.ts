// LOCAL ONLY (not committed): a fixture flow shaped like S2's public projection, for the UI audit.
export const FIXTURE = {
  id: '11111111-1111-4111-8111-111111111111', key: 'restaurants-get-started', name: 'Restaurants: get started', version: 3, audience: 'host', kind: 'flow', slug: 'restaurants',
  own_page: { h: 'Fill the quiet nights at {business},', em: 'not just weekends.', lead: 'Two quick steps and we will show you the best way to start, {first name}.', bg: 'night' },
  flow: {
    schema: 'flow/1',
    design: { layout: 'page', head: 'Fill the quiet nights', em: 'not just weekends.', reasons: ['Bookings, deposits and special nights', 'Free to set up', 'Ari sets it up with you'], phone_steps: true, placeholder_fallbacks: { business: 'your place' } },
    entry_points: [{ id: 'own', kind: 'own_page', slug: 'restaurants', version: { head: 'Quiet Tuesdays?', em: 'Fix them.' } }, { id: 'meta_food', kind: 'ad', version: { head: 'Fill the quiet nights at {business}', reasons: ['Bookings', 'Deposits'] } }],
    tracking: {},
    steps: [
      { id: 'about', type: 'details', next: 'taps', fields: [{ key: 'whatsapp' }, { key: 'email' }, { key: 'name' }, { key: 'business' }, { key: 'social', required: false }] },
      { id: 'taps', type: 'questions', mode: 'graded', question_set_id: 'q1', question_set_version: 2, next: 'route', questions: [
        { key: 'q_rev', wording: 'Roughly how much do you take in a month?', answers: [{ key: 'a', label: 'A lot' }, { key: 'b', label: 'Some' }, { key: 'c', label: 'Little' }] },
        { key: 'q_book', wording: 'Do you take bookings today?', answers: [{ key: 'a', label: 'Yes, messy' }, { key: 'b', label: 'Yes, a tool' }, { key: 'c', label: 'No' }] },
        { key: 'q_busy', wording: 'Do you host private bookings or group nights?', answers: [{ key: 'a', label: 'Every week' }, { key: 'b', label: 'A few a month' }, { key: 'c', label: 'Rarely' }] },
        { key: 'q_size', wording: 'How many covers on a good night?', answers: [{ key: 'a', label: '100 or more' }, { key: 'b', label: '40 to 100' }, { key: 'c', label: 'Under 40' }] },
        { key: 'q_who', wording: 'Who decides on a tool like this?', answers: [{ key: 'a', label: 'Me' }, { key: 'b', label: 'Someone on my team' }, { key: 'c', label: 'Not sure yet' }] },
      ] },
      { id: 'route', type: 'route', paths: [{ id: 'a', conditions: [{ kind: 'grade', is: 'A' }], next: 'book' }, { id: 'b', conditions: [{ kind: 'grade', is: 'B' }], next: 'start_free' }, { id: 'o', otherwise: true, next: 'welcome' }] },
      { id: 'book', type: 'booking', calendar_key: 'host-demo', watch: { src: 'https://example.com/v.mp4', caption: 'Before the call: the 5-minute demo for restaurants' } },
      { id: 'start_free', type: 'page', blocks: [
        { type: 'heading', text: 'Here is what Mingla Host does for', em: 'restaurants.' },
        { type: 'video', src: 'https://example.com/v.mp4', caption: 'Watch: Mingla for restaurants · 1:00' },
        { type: 'list', items: ['Free to set up; a fee only on paid tickets', 'One link for bookings, deposits and special nights', 'Ari sets it up with you in minutes'] },
        { type: 'button', label: 'Start free', to: { handoff: 'host_app' } },
      ] },
      { id: 'welcome', type: 'page', blocks: [
        { type: 'heading', text: 'We are glad you are here,', em: '{first name}.' },
        { type: 'text', text: 'Mingla Host is free to set up. Make your first page today, at your own pace.' },
        { type: 'button', label: 'Get started free', to: { handoff: 'host_web' } },
      ] },
    ],
  },
}
