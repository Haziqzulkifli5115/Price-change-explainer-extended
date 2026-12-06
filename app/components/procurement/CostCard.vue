<script setup lang="ts">
// One of the three costings: amount, date, FX used, and the reproduction check (red when it fails).
import type { CostingView } from '#shared/procurement-api'
import { formatDate } from '#shared/time'

defineProps<{ costing: CostingView }>()
</script>

<template>
  <UCard :ui="{ body: 'space-y-2' }">
    <template #header>
      <h2 class="font-semibold">
        {{ costing.label }}
      </h2>
      <p class="text-xs text-muted">
        Costing date {{ formatDate(costing.costingDate) }}
      </p>
    </template>
    <p v-if="costing.materialCost" class="text-2xl font-semibold tabular-nums">
      MYR {{ fixed(costing.materialCost, 4) }}
    </p>
    <UAlert v-if="costing.error" color="error" variant="solid" title="Could not be calculated" :description="costing.error" role="alert" />
    <p v-if="costing.fx.length" class="text-xs text-muted">
      FX: <span v-for="(r, i) in costing.fx" :key="r.currency">{{ i ? ', ' : '' }}{{ r.currency }} {{ r.rate }}</span>
      (TCURR {{ formatDate(costing.fx[0]?.validFrom) }})
    </p>
    <p v-if="costing.fxNote" class="text-xs font-medium text-warning">
      {{ costing.fxNote }}
    </p>
    <template v-if="costing.check">
      <p v-if="costing.check.passed" class="flex items-center gap-1 text-xs text-success">
        <UIcon name="i-lucide-circle-check" aria-hidden="true" />
        Matches {{ costing.check.against }} ({{ costing.check.expected }})
      </p>
      <UAlert
        v-else
        color="error"
        variant="solid"
        title="Reproduction check failed"
        :description="`${costing.check.against}: expected ${costing.check.expected}, calculated ${costing.check.actual ?? 'nothing'}. ${costing.check.lineMismatches.join('; ')}`"
        role="alert"
      />
    </template>
    <slot />
  </UCard>
</template>
