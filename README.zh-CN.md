# RunForge

[重复恢复、导入与锁竞争实验](docs/engineering.md) · [CI](https://github.com/dassin-alan/runforge/actions/workflows/ci.yml)

[English](README.md) · [Architecture](ARCHITECTURE.md) · [Limits](EVIDENCE/known-limitations.md)

逐步推进虚拟时钟，观察任务重试、资源锁与补偿，再从事件记录恢复工作流。

![工作流执行结果](docs/happy-dag.png)

## 本地运行

Node.js 24 · npm · http://localhost:5173

~~~sh
npm ci
npm run dev
~~~

## 控制台实验

1. [让任务失败一次，查看退避结束后再次调度的时刻。](docs/retry-recovery.png)
2. [安排两个任务竞争同一资源，观察持锁者与等待队列。](docs/lock-contention.png)
3. [在执行途中模拟崩溃，检查可用快照并回放事件日志。](docs/crash-recovery.png)

~~~mermaid
flowchart LR
  DAG --> Scheduler --> Locks --> Tasks --> Events
  Events --> Recovery
  Snapshot --> Recovery
~~~

## 验证

~~~sh
npx playwright install chromium
npm run typecheck
npm test
npm run build
npm run test:e2e
npm run verify:benchmark
~~~

先关闭开发服务器，让测试启动独立实例。基准检查会访问 npm 审计服务，重新运行测试、生成截图并校验本地 ZIP。日志和打包文件保留在本机。

这是本机教学模拟器，实验状态可导出。请勿存入真实业务数据。


## 来源与许可

OpenCode / DeepSeek V4 Flash · 源自确定性引擎编程实验。仓库保留原始基准包标识。项目代码尚未授予开源许可，第三方依赖遵循各自的许可证。
