# 询单原声分析器 (inquiry-voice-analyzer)

本地网页工具：读取 CSV 询单原声、建立索引，支持售前/售后分析、关键词检索、增量更新。

## 功能

- **文件夹扫描**：配置本地目录，递归读取全部 `.csv`
- **网页上传**：拖拽/选择 CSV 增量合并
- **全文检索**：原声内容、买家昵称、标签、商品 ID
- **售前 / 售后分析**：阶段分布、高频问题 TOP、独立买家数
- **增量更新**：监听文件夹变化自动重建（可选）
- **快捷关键词**：牙套、正畸、有什么区别、智商税等

## 支持的 CSV 格式

1. **清洗后格式**（如 `cleaned_1046564155186.csv`）
2. **原始导出格式**（如 `锐舞旗舰店20260701-20260701.csv`）

仅索引「客户消息」行，自动识别 UTF-8 / GBK 编码。

## 快速开始

### 1. 安装依赖

```powershell
cd C:\Users\admin\Projects\inquiry-voice-analyzer
npm install
```

### 2. 配置数据目录（可选）

复制并编辑配置：

```powershell
copy config.example.json config.json
```

默认已包含：
- `C:\Users\admin\Downloads`
- `C:\Users\admin\Desktop\全店铺成交明细`

### 3. 启动

```powershell
npm start
```

浏览器打开：**http://localhost:3847**

### 4. 首次使用

1. 点击 **「重建索引」** 扫描全部 CSV
2. 在 **「原声检索」** 搜索关键词（如 `牙套`、`正畸`）
3. 在 **「售前分析 / 售后分析」** 查看高频问题

## 更新数据

| 方式 | 操作 |
|------|------|
| 新增 CSV 到已配置文件夹 | 点击「重建索引」或开启「监听文件夹」 |
| 临时文件 | 设置页 → 上传 CSV |
| 全量重置 | 设置页 → 清空索引 → 重建 |

索引数据保存在 `data/messages.json`，可备份。

## API（供扩展）

| 接口 | 说明 |
|------|------|
| `GET /api/overview` | 概览统计 |
| `GET /api/stage/:stage` | 阶段专项分析 |
| `GET /api/search?q=&stage=&productId=` | 搜索 |
| `GET /api/keyword/:word` | 关键词分析 |
| `POST /api/index/rebuild` | 重建索引 |
| `POST /api/upload` | 上传 CSV |
| `PUT /api/config` | 更新配置 |

## 技术栈

- Node.js + Express
- FlexSearch 全文索引
- 纯 HTML/CSS/JS 前端（无需构建）

---

*适用于 PQ5/PH5 等淘宝客服 CSV 询单数据分析*
