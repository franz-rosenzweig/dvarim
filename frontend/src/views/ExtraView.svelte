<script>
  /** The lists only Quick Find reaches (engine/src/views.js): Tomorrow,
   *  Deadlines, All Projects and Logged Projects, each one run as the engine
   *  sorts it. */
  import { keyed } from '../lib/keyed.js';
  import ListTitle from '../components/ListTitle.svelte';
  import EventsBlock from '../components/EventsBlock.svelte';
  import TodoList from '../components/TodoList.svelte';
  import ProjectRow from '../components/ProjectRow.svelte';
  import EmptyState from '../components/EmptyState.svelte';
  import { app } from '../lib/store.svelte.js';
  import { EXTRA_LISTS } from '../lib/icons.js';

  let data = $derived(app.data);
  let list = $derived(EXTRA_LISTS[app.view.id] || { name: '', icon: 'heading' });
  let items = $derived((data && data.items) || []);
  let projects = $derived((data && data.projects) || []);
  let events = $derived((data && data.events) || []);
</script>

{#if data}
  <ListTitle icon={list.icon} name={list.name} />
  {#if events.length}<EventsBlock {events} />{/if}
  {#if projects.length}
    <div class="rows" style="margin-top:12px">
      {#each keyed(projects) as [rowKey, p] (rowKey)}<ProjectRow project={p} sub />{/each}
    </div>
  {/if}
  <TodoList {items} sub dlFlag style="margin-top:12px" />
  {#if !items.length && !projects.length && !events.length}<EmptyState kind="extra" />{/if}
{/if}
