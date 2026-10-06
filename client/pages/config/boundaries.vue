<template>
  <div>
    <app-settings-content header-text="智能标注模型" description="全服务共享的模型配置，由 ABS 服务端保存并执行。书籍只需开启一次自动跳过；无需逐书或逐客户端填写 API。">
      <settings-boundary-models v-if="allowed" />
      <p v-else role="alert">需要管理员及修改权限。</p>
    </app-settings-content>
  </div>
</template>
<script>
export default {
  computed: { allowed() { return this.$store.getters['user/getIsAdminOrUp'] && this.$store.getters['user/getUserCanUpdate'] } }
}
</script>
