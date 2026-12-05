<script setup lang="ts">
definePageMeta({ roles: ['supplier'] })
useHead({ title: 'Supplier price submissions' })
</script>

<template>
  <section aria-labelledby="page-title" class="space-y-2">
    <h1 id="page-title" class="text-xl font-semibold">
      Supplier price submissions
    </h1>
    <p class="text-muted">
      Submitting new prices with a reason will be available here.
    </p>
  </section>
</template>
