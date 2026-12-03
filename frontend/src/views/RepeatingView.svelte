<script>
  import { keyed } from '../lib/keyed.js';
  import ListTitle from '../components/ListTitle.svelte';
  import TodoList from '../components/TodoList.svelte';
  import ProjectRow from '../components/ProjectRow.svelte';
  import EmptyState from '../components/EmptyState.svelte';
  import { app } from '../lib/store.svelte.js';
  import { repeatGroups } from '../lib/repeating.js';

  let data = $derived(app.data);
  let groups = $derived(repeatGroups((data && data.items) || [], (data && data.projects) || []));
</script>

{#if data}
  <ListTitle icon="repeating" name="Repeating" />
  {#each groups as g, i (g.id)}
    <div class="hd grp" style:margin-top={i ? '26px' : '14px'}>{g.name}</div>
    {#if g.projects.length}
      <div class="rows">
        {#each keyed(g.projects) as [rowKey, p] (rowKey)}<ProjectRow project={p} sub />{/each}
      </div>
    {/if}
    <!-- no context: the order is the dates', so nothing is dropped or reordered here -->
    <TodoList items={g.items} sub dlFlag />
  {/each}
  {#if !groups.length}<EmptyState kind="repeating" />{/if}
{/if}
