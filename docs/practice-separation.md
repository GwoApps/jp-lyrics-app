# 练唱的人声与伴奏分离评估

## 选择

保留现有 HTDemucs。它已能在本机 CPU 上完成分离，复用同一份人声做 pYIN 和分轨编码即可，避免每次练习重复推理。优先试验 Mel-Band RoFormer 的人声模型，尤其关注日语辅音、尾音、混响、和声与鼓点泄漏。下表是论文与实现的评估，只有 HTDemucs 在本机跑过。

| 候选 | 证据 | 应用判断 |
| --- | --- | --- |
| [HTDemucs](https://arxiv.org/abs/2211.08553) | 联合处理波形和频谱，使用跨域 Transformer。当前 pitch-trainer 已内置其模型。 | 用作基线。人声估计中混入的乐器也会从残差伴奏中被减去。原曲保留，以便随时对照。 |
| [Mel-Band RoFormer](https://arxiv.org/abs/2310.01809) | 论文在 MUSDB18HQ 上报告其人声分离优于 [BS-RoFormer](https://arxiv.org/abs/2309.02612)。[开源实现和权重索引](https://github.com/ZFTurbo/Music-Source-Separation-Training/blob/main/docs/pretrained_models.md)提供多种配置。 | 最值得试听的质量候选。上述结果不能直接推断它在本机优于当前 HTDemucs。需按具体 checkpoint 核对训练数据、许可和资源需求。 |
| [Windowed RoFormer](https://arxiv.org/abs/2510.25745) | 作者用局部窗口和注意力汇聚点降低计算量，报告相对原模型保留约 92% 的 SDR 表现，计算量缩减约 44.5 倍。[官方代码和模型入口](https://github.com/smulelabs/windowed-roformer)。 | 如果离线等待太久，可优先验证这个方向。论文比较对象为其 RoFormer 基线，FLOPs 比例不能换算成本机 CPU 时间。官方实现用 FlexAttention，需先核对 PyTorch 版本和硬件支持。 |
| [Mel-RoFormer 人声分离与旋律转录](https://arxiv.org/abs/2409.04702) | 将分离、主旋律转录作为两个任务分别训练。 | 如果人声听起来干净但参考音高仍有八度错误，可单独对照旋律转录与当前 pYIN。 |

## 如何判断是否值得切换

用获授权的原唱及独立干声、伴奏做配对，按同一采样率和时间轴混合。覆盖清唱、密集乐器、多人和声、长混响和弱起句。在相同 CPU 线程数下记录冷启动、热启动、耗时与音频时长之比、峰值内存。对同一片段分别试听人声咬字与伴奏残留，并记录两轨的 SI-SDR。没有干声真值的曲目只做盲听，不报告分离分数。

保持音高算法、评分阈值和时间对齐方式不变，对照干声参考上的有声音高覆盖率、50 音分内命中率及八度错误。重点检查伴奏泄漏是否导致间奏误判。若换模型只改善离线分离指标但影响跟唱判定或超出机器资源，仍保留 HTDemucs。
