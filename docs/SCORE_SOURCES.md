# 曲目乐谱与开源资源来源说明（Score & Asset Sources）

本文档集中记录 PianoVis（3D 钢琴可视化演奏与指法教学）所引用的全部乐谱数据集、3D 模型与音源资源来源、数量统计及加工处理说明。

> **使用声明**：本项目收录的全部乐谱数据仅供个人钢琴学习、乐理研究与可视化演奏练习使用，不作任何商业用途。相关乐曲的词曲著作权归原作曲家、作词人及版权方所有。如有版权疑问或需移除指定曲目，请通过 GitHub Issue 联系仓库维护者处理。

---

## 一、曲库总览

当前版本共收录 **280 首** 曲目（5 首内置启蒙乐曲 + 275 份独立 JSON 乐谱）：

| 分类 | 数量 | 主要来源 |
| --- | ---: | --- |
| 启蒙音乐（Beginner） | 9 | 5 首内置编配 + `musetrainer/library` 4 首 |
| 古典音乐（Classical） | 76 | `musetrainer/library` 41 首 + `piano-midi.de` / `cheriell/ClassicalPianoMIDI-dataset` 35 首 |
| 华语流行音乐（Pop） | 195 | `music-x-lab/POP909-Dataset`（基础 45 首 + 扩展 150 首） |
| **合计** | **280** | **内置 5 首 + `public/scores/*.json` 275 份** |

---

## 二、启蒙与基础古典乐谱

- **来源仓库**：[`musetrainer/library`](https://github.com/musetrainer/library)（MusicXML 格式）
- **收录范围**：共 **45 首** 独立 JSON 乐谱，包括：
  - **4 首启蒙与传统民谣**：《绿袖子》（`greensleeves`）、《钟声颂歌》（`carol-of-the-bells`）、《啊朋友再见》（`bella-ciao`）、《小星星十二段变奏曲》（`twinkle-variations`）。
  - **41 首基础古典与轻音乐经典**：覆盖巴洛克、古典主义、浪漫主义、印象派、拉格泰姆（Ragtime）与现代新世纪风格（包括巴赫、佩措尔德、帕赫贝尔、莫扎特、贝多芬、肖邦、李斯特、舒伯特、柴可夫斯基、勃拉姆斯、里姆斯基-科萨科夫、德彪西、萨蒂、乔普林、保罗·德·塞内维尔等作品）。
- **内置启蒙乐曲（5 首）**：《铃儿响叮当》（`jingle-bells`）、《生日快乐》（`happy-birthday`）、《新年好》（`happy-new-year`）、《欢乐颂》（`ode-to-joy`）、《两只老虎》（`two-tigers`）——为项目内置教学编配，不依赖外部乐谱文件。

---

## 三、扩展古典钢琴乐谱（35 首）

- **来源数据库**：[`piano-midi.de`](http://www.piano-midi.de/)（镜像数据集仓库：[`cheriell/ClassicalPianoMIDI-dataset`](https://github.com/cheriell/ClassicalPianoMIDI-dataset)，SMF MIDI 格式）
- **目录与文件**：`public/scores/cls-*.json`、`src/data/catalog/classicalExtraCatalog.ts`、`src/data/songDetailsClassicalExtra.ts`
- **作曲家与曲目明细（共 35 首，94,377 个音符）**：
  - **肖邦（Frédéric Chopin，9 首）**：《幻想即兴曲》（`cls-chpn-op66`）、《革命练习曲》（`cls-chpn-op10-e12`）、《黑键练习曲》（`cls-chpn-op10-e05`）、《冬风练习曲》（`cls-chpn-op25-e11`）、《英雄波兰舞曲》（`cls-chpn-op53`）、《华丽大圆舞曲》（`cls-chp-op18`）、《雨滴前奏曲 Op. 28 No. 15》（`cls-chpn-p15`）、《降 D 大调夜曲 Op. 27 No. 2》（`cls-chpn-op27-2`）、《葬礼进行曲 Op. 35 No. 3》（`cls-chpn-op35-3`）。
  - **贝多芬（Ludwig van Beethoven，4 首）**：《悲怆奏鸣曲 第一乐章》（`cls-pathetique-1`）、《悲怆奏鸣曲 第三乐章》（`cls-pathetique-3`）、《热情奏鸣曲 第一乐章》（`cls-appass-1`）、《华尔斯坦奏鸣曲 第一乐章》（`cls-waldstein-1`）。
  - **舒曼（Robert Schumann，3 首）**：《梦幻曲 Op. 15 No. 7》（`cls-scn15-7`）、《异国与异国人民》（`cls-scn15-1`）、《快乐的农夫》（`cls-scn68-10`）。
  - **舒伯特（Franz Schubert，3 首）**：《降 E 大调即兴曲 Op. 90 No. 2》（`cls-schuim-2`）、《降 G 大调即兴曲 Op. 90 No. 3》（`cls-schuim-3`）、《f 小调音乐瞬间 Op. 94 No. 3》（`cls-schumm-3`）。
  - **李斯特（Franz Liszt，2 首）**：《匈牙利狂想曲第二号》（`cls-liz-rhap02`）、《超技练习曲：鬼火》（`cls-liz-et-trans5`）。
  - **拉赫玛尼诺夫（Sergei Rachmaninoff，2 首）**：《升 c 小调前奏曲 Op. 3 No. 2》（`cls-rac-op3-2`）、《g 小调前奏曲 Op. 23 No. 5》（`cls-rac-op23-5`）。
  - **德彪西（Claude Debussy，2 首）**：《黑娃娃的步态舞》（`cls-debussy-cc-6`）、《贝加摩组曲前奏曲》（`cls-deb-prel`）。
  - **格里格（Edvard Grieg，2 首）**：《致春天 Op. 43 No. 6》（`cls-grieg-spring`）、《特罗尔德豪根的婚礼日》（`cls-grieg-wedding`）。
  - **门德尔松（Felix Mendelssohn，2 首）**：《威尼斯船歌 Op. 62 No. 5》（`cls-mnd-op62-5`）、《甜蜜的回忆》（`cls-mnd-op19-1`）。
  - **其他作曲家（6 首）**：克莱门蒂《C 大调小奏鸣曲 Op. 36 No. 1》（`cls-clementi-36-1`）、拉威尔《水之嬉戏》（`cls-rav-eau`）、勃拉姆斯《降 E 大调间奏曲 Op. 117 No. 1》（`cls-brahms-117-1`）、穆索尔斯基《图画展览会：漫步》（`cls-muss-1`）、辛丁《春之歌 Op. 32 No. 3》（`cls-sinding-spring`）、阿尔贝尼兹《探戈 Op. 165 No. 2》（`cls-alb-esp2`）。
- **数据转换与整理说明**：
  - 使用 Python 标准库解析原 SMF MIDI 中的速度变化、拍号、调号、CC64 延音踏板事件与力度曲线。
  - 优先保留原曲双音轨左右手分轨，多声部与踏板低音轨（如 `mendel_op19_1`、`grieg_spring`、`rac_op3_2`、`rav_eau`）单独归并校验，同时保留作曲家原意的双手交叉演奏段落。
  - 单手同时发声上限为 5 个音，音高限制在 `21..108`（88 键标准音域），力度归一化至 `0.15..1.0`，并自动生成 `1..5` 实用指法与 56 音预览谱条。
  - `cls-muss-1`（《漫步》）在进入下一段《侏儒》（Gnomus）前于第 `139.0` 拍干净裁切。

---

## 四、华语流行钢琴乐谱（195 首）

- **来源数据集**：[`music-x-lab/POP909-Dataset`](https://github.com/music-x-lab/POP909-Dataset)（Wang et al., *POP909: A Pop-song Dataset for Music Arrangement Generation*, ISMIR 2020）
- **目录与文件**：`public/scores/pop-*.json`、`src/data/catalog/popCatalog.ts`、`src/data/catalog/popExtraCatalog.ts`、`src/data/songDetails.ts`、`src/data/songDetailsPopExtra.ts`
- **收录范围（共 195 首，309,174 个音符）**：
  - **基础曲目（45 首）**：周杰伦（23 首）、林俊杰（16 首）、陈奕迅（6 首：`pop-067` 不要说话、`pop-220` 十年、`pop-494` 无条件、`pop-609` 爱情转移、`pop-844` 阴天快乐、`pop-896` 可以了）。
  - **扩展曲目（150 首）**：覆盖 23 位华语歌手共 149 首（邓丽君 15、许嵩 10、王菲 9、梁静茹 8、薛之谦 8、林宥嘉 8、刘德华 8、张宇 8、蔡依林 7、张杰 7、张学友 6、张惠妹 6、李健 6、刘若英 6、张靓颖 6、田馥甄 5、张信哲 5、李荣浩 4、五月天 4、王力宏 4、毛不易 4、孙燕姿 3、陶喆 2），以及 `pop-712`《红玫瑰》（张碧晨翻唱版本，档案已明确标注原唱陈奕迅）。
- **加工与质量校验说明**：
  - **音高有序的左右手分离**：在全量 195 首流行乐谱中实施动态音高排序分轨（保证同时及重叠时窗内满足 `max(left.midi) <= min(right.midi)`），彻底消除男声低音旋律与左手伴奏倒置引起的“手部重叠/打架”现象（校验结果：同时刻倒置为 `0`，延音重叠交叉为 `0`），单手并发上限 5 音，新增曲目单手跨度控制在 `14` 半音以内。
  - **人体工学指法重算**：分轨后为全部音符重新计算连续、舒适的 `1..5` 指法编号。
  - **倍速与调性校准**：对原数据集中出现半拍记谱（Half-time）的曲目（如 `pop-609`、`pop-296`、`pop-304`、`pop-386`、`pop-462`、`pop-580`）统一进行 2× 节拍缩放与 BPM 修正；对与实际主和弦走向不符的相对大小调标签进行核校（如 `pop-067` `B` 大调、`pop-494` `C` 大调）。
  - **速度术语与元数据清理**：全部 195 首曲目的 `tempoMarking` 均与 `src/utils/musicTheory.ts` 的双语词表一一对应；清理全部 `names.popular` 中的专辑标签与宣传词，仅保留真实别名（如《十年》→《明年今日（粤语原版）》），并逐条核验歌词引用、专辑名称与发行年份。

---

## 五、3D 手模与钢琴音源

| 资源 | 来源 | 协议 / 授权 | 用途 |
| --- | --- | --- | --- |
| 通用 25 骨骼 3D 手模（`left.glb`、`right.glb`） | [`@webxr-input-profiles/assets`](https://github.com/immersive-web/webxr-input-profiles) | **MIT License** | 3D 半透明双手与逐指逆运动学（Inverse Kinematics, IK）指法演示（存放于 `public/models/hands/`） |
| Salamander Grand Piano 三角钢琴采样音源 | [`tonejs.github.io/audio/salamander/`](https://tonejs.github.io/audio/salamander/)（采样制作：Alexander Holm） | **CC-BY-3.0** | 演奏厅分层按需加载的 30 键位真实三角钢琴多采样音频（无网络或加载期间自动无缝降级至 Web Audio 合成钢琴） |

---

## 六、项目开源协议

PianoVis 源代码本身基于 **MIT License** 开源发布，详见仓库根目录 [`LICENSE`](../LICENSE)。上述第三方乐谱、3D 模型与音源仍各自遵循其原始许可协议与版权声明。
