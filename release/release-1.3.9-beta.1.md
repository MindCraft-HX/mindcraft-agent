MindCraft-Agent v1.3.9-beta.1 更新日志

新功能（实验性，默认关闭）
- Workbench 工作台 Phase 3：统一单层 tab 条（Agent 项目 cluster / 聊天 / 文档）
- 文档域接入 Workbench：document:home 与 document:* 真实宿主，懒挂载、关闭即销毁
- 导航切换为 typed intent，openDocTabs 一次性迁移至 Workbench 布局
- tab 跨栏拖拽移动 = 显式左右分屏/合并入口；Agent 项目 tab 拖拽排序
- 窄屏 parked group 折叠（宽度 < 2×320 时右侧栏驻车，导航命中自动提升）
- 20 item / 16 文档上限明确提示，不再静默拒绝
- Ctrl+W 按组合 tab 类型路由关闭（项目 / 文档 dirty guard / 驻存单例隐藏）
- 以上能力经构建期开关 VITE_WORKBENCH_UI=1 启用，默认走原有稳定 UI
