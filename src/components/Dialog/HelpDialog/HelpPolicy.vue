<template>
  <QPage class="relative-absolute-wrapper scroller bg-background">
    <!-- eslint-disable-next-line vue/no-v-html -->
    <div class="q-pa-md markdown markdown-body" v-html="policyHtml"></div>
  </QPage>
</template>

<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useMarkdownItWithoutHtml } from "@/plugins/markdownItPlugin";

const props = defineProps<{
  policy: string;
}>();
const policyHtml = ref("");

// 外部エンジンの利用規約も表示するため、生 HTML を解釈しないインスタンスを使う
const md = useMarkdownItWithoutHtml();

onMounted(async () => {
  policyHtml.value = md.render(props.policy);
});
</script>

<style scoped lang="scss">
.root {
  .scroller {
    width: 100%;
    overflow: auto;
  }
}
</style>
