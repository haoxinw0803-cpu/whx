/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useRef, useEffect } from 'react';
import { GoogleGenAI } from "@google/genai";
import { Camera, Mic, Sparkles, AlertCircle, RefreshCw, Info } from 'lucide-react';
import Markdown from 'react-markdown';
import { motion, AnimatePresence } from 'motion/react';

const GEMINI_MODEL = "gemini-3-flash-preview";

export default function App() {
  const [isCameraActive, setIsCameraActive] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analysisResult, setAnalysisResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [countdown, setCountdown] = useState<number | null>(null);

  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);

  // Initialize camera and microphone
  const startCamera = async () => {
    setError(null);
    try {
      // Try to get both video and audio
      const mediaStream = await navigator.mediaDevices.getUserMedia({
        video: { 
          facingMode: 'user',
          width: { ideal: 1280 },
          height: { ideal: 720 }
        },
        audio: true
      });
      setStream(mediaStream);
      if (videoRef.current) {
        videoRef.current.srcObject = mediaStream;
      }
      setIsCameraActive(true);
    } catch (err: any) {
      console.error("Error accessing camera/mic:", err);
      
      // Fallback: Try video only if audio fails or if there's a timeout
      if (err.name === 'NotReadableError' || err.name === 'AbortError' || err.message.includes('Timeout')) {
        try {
          console.log("Attempting video-only fallback...");
          const videoOnlyStream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: 'user' }
          });
          setStream(videoOnlyStream);
          if (videoRef.current) {
            videoRef.current.srcObject = videoOnlyStream;
          }
          setIsCameraActive(true);
          setError("注意：未能开启麦克风，分析将仅基于视觉特征。");
        } catch (fallbackErr) {
          setError("无法访问摄像头。请检查权限设置或尝试刷新页面。");
        }
      } else if (err.name === 'NotAllowedError') {
        setError("权限被拒绝。请在浏览器设置中允许访问摄像头和麦克风。");
      } else {
        setError(`访问失败: ${err.message || '未知错误'}`);
      }
    }
  };

  const stopCamera = () => {
    if (stream) {
      stream.getTracks().forEach(track => track.stop());
      setStream(null);
      setIsCameraActive(false);
    }
  };

  useEffect(() => {
    return () => stopCamera();
  }, []);

  const captureFrame = (): string | null => {
    if (!videoRef.current || !canvasRef.current) return null;
    const canvas = canvasRef.current;
    const video = videoRef.current;
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', 0.8).split(',')[1];
    }
    return null;
  };

  const startAnalysis = async () => {
    if (!stream) return;

    setIsRecording(true);
    setAnalysisResult(null);
    setError(null);
    audioChunksRef.current = [];

    const mediaRecorder = new MediaRecorder(stream);
    mediaRecorderRef.current = mediaRecorder;

    const hasAudio = stream.getAudioTracks().length > 0;

    mediaRecorder.ondataavailable = (event) => {
      if (event.data.size > 0 && hasAudio) {
        audioChunksRef.current.push(event.data);
      }
    };

    const frames: string[] = [];
    
    // Start recording
    mediaRecorder.start();

    // Capture 3 frames over 3 seconds
    let count = 3;
    setCountdown(count);
    
    const interval = setInterval(() => {
      const frame = captureFrame();
      if (frame) frames.push(frame);
      count--;
      setCountdown(count);
      if (count === 0) {
        clearInterval(interval);
        mediaRecorder.stop();
      }
    }, 1000);

    mediaRecorder.onstop = async () => {
      setIsRecording(false);
      setCountdown(null);
      setIsAnalyzing(true);

      let audioBase64 = "";
      if (hasAudio && audioChunksRef.current.length > 0) {
        const audioBlob = new Blob(audioChunksRef.current, { type: 'audio/webm' });
        audioBase64 = await blobToBase64(audioBlob);
      }

      try {
        await performGeminiAnalysis(frames, audioBase64);
      } catch (err) {
        console.error("Analysis failed:", err);
        setError("分析失败。请重试。");
      } finally {
        setIsAnalyzing(false);
      }
    };
  };

  const blobToBase64 = (blob: Blob): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const base64String = (reader.result as string).split(',')[1];
        resolve(base64String);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  };

  const performGeminiAnalysis = async (frames: string[], audioBase64: string) => {
    const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY! });
    
    const imageParts = frames.map(data => ({
      inlineData: {
        mimeType: "image/jpeg",
        data
      }
    }));

    const parts: any[] = [...imageParts];
    
    if (audioBase64) {
      parts.push({
        inlineData: {
          mimeType: "audio/webm",
          data: audioBase64
        }
      });
    }

    const prompt = `
      你是一个专业的社交观察者和风格分析师。
      基于提供的多张图片（展示了用户的穿搭、表情、动作）${audioBase64 ? '和一段音频（展示了用户的声音和语气）' : ''}，
      请从以下几个维度进行深度分析，并最终给出一个关于其“氛围感”和可能“性取向”的趣味性猜测。
      
      分析维度：
      1. 穿搭风格 (Outfit Style): 分析服装的剪裁、颜色搭配、配饰等。
      2. 表情与神态 (Expression): 分析面部表情传达的情绪和气质。
      3. 动作与仪态 (Movement/Pose): 分析姿势和动态感。
      ${audioBase64 ? '4. 声音特质 (Voice): 分析音色、语调和表达方式。' : ''}
      
      最后，给出一个综合的“性取向氛围”猜测。
      
      注意：
      - 这是一个娱乐性质的分析，语气要专业、幽默且富有洞察力。
      - 避免刻板印象，更多从“气质”和“审美倾向”出发。
      - 使用中文回答。
      - 格式要美观，使用 Markdown。
    `;

    const response = await ai.models.generateContent({
      model: GEMINI_MODEL,
      contents: { 
        parts: [
          ...parts,
          { text: prompt }
        ] 
      },
    });

    setAnalysisResult(response.text || "未能生成分析结果。");
  };

  return (
    <div className="min-h-screen bg-[#0a0502] text-[#e0d8d0] font-sans selection:bg-[#ff4e00]/30">
      {/* Background Atmosphere */}
      <div className="fixed inset-0 pointer-events-none overflow-hidden">
        <div className="absolute top-[-10%] left-[-10%] w-[60%] h-[60%] bg-[#3a1510] rounded-full blur-[120px] opacity-40 animate-pulse" />
        <div className="absolute bottom-[-10%] right-[-10%] w-[50%] h-[50%] bg-[#ff4e00] rounded-full blur-[150px] opacity-20" />
      </div>

      <main className="relative z-10 max-w-4xl mx-auto px-6 py-12">
        {/* Header */}
        <header className="mb-12 text-center">
          <motion.div 
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            className="inline-flex items-center gap-2 px-3 py-1 rounded-full border border-[#ff4e00]/30 bg-[#ff4e00]/10 text-[#ff4e00] text-xs font-medium tracking-widest uppercase mb-4"
          >
            <Sparkles size={14} />
            AI Multimodal Analysis
          </motion.div>
          <motion.h1 
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.1 }}
            className="text-5xl md:text-7xl font-serif font-light tracking-tight mb-4"
          >
            VibeCheck <span className="italic text-[#ff4e00]">AI</span>
          </motion.h1>
          <motion.p 
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.2 }}
            className="text-[#e0d8d0]/60 max-w-lg mx-auto text-lg"
          >
            通过视觉与听觉的深度捕捉，解析你的社交氛围与气质倾向。
          </motion.p>
        </header>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-12 items-start">
          {/* Capture Section */}
          <section className="space-y-6">
            <div className="relative aspect-[3/4] rounded-3xl overflow-hidden border border-white/10 bg-white/5 backdrop-blur-3xl shadow-2xl group">
              {!isCameraActive ? (
                <div className="absolute inset-0 flex flex-col items-center justify-center p-8 text-center space-y-6">
                  <div className="w-20 h-20 rounded-full bg-white/5 flex items-center justify-center border border-white/10 group-hover:scale-110 transition-transform duration-500">
                    <Camera className="text-[#ff4e00]" size={32} />
                  </div>
                  <div className="space-y-2">
                    <h3 className="text-xl font-medium">准备开始分析</h3>
                    <p className="text-sm text-[#e0d8d0]/40">我们需要访问您的摄像头和麦克风来捕捉氛围数据。</p>
                  </div>
                  <button 
                    onClick={startCamera}
                    className="px-8 py-3 rounded-full bg-[#ff4e00] text-white font-medium hover:bg-[#ff4e00]/90 transition-all active:scale-95 shadow-lg shadow-[#ff4e00]/20"
                  >
                    开启摄像头
                  </button>
                </div>
              ) : (
                <>
                  <video 
                    ref={videoRef} 
                    autoPlay 
                    playsInline 
                    muted 
                    className="w-full h-full object-cover"
                  />
                  
                  {/* Overlay UI */}
                  <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent pointer-events-none" />
                  
                  <div className="absolute top-4 left-4 right-4 flex justify-between items-center">
                    <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-black/40 backdrop-blur-md border border-white/10">
                      <div className={`w-2 h-2 rounded-full ${isRecording ? 'bg-red-500 animate-pulse' : 'bg-green-500'}`} />
                      <span className="text-[10px] uppercase tracking-widest font-bold">
                        {isRecording ? 'Recording' : 'Live Feed'}
                      </span>
                    </div>
                    <button 
                      onClick={stopCamera}
                      className="p-2 rounded-full bg-black/40 backdrop-blur-md border border-white/10 hover:bg-white/10 transition-colors"
                    >
                      <RefreshCw size={16} />
                    </button>
                  </div>

                  {countdown !== null && (
                    <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                      <motion.div 
                        key={countdown}
                        initial={{ scale: 2, opacity: 0 }}
                        animate={{ scale: 1, opacity: 1 }}
                        exit={{ scale: 0.5, opacity: 0 }}
                        className="text-8xl font-serif italic text-white drop-shadow-2xl"
                      >
                        {countdown}
                      </motion.div>
                    </div>
                  )}

                  <div className="absolute bottom-8 left-0 right-0 flex justify-center px-8">
                    {!isRecording && !isAnalyzing && (
                      <button 
                        onClick={startAnalysis}
                        disabled={isAnalyzing}
                        className="group relative flex items-center gap-3 px-10 py-4 rounded-full bg-white text-black font-bold hover:bg-[#ff4e00] hover:text-white transition-all duration-300 active:scale-95 shadow-2xl"
                      >
                        <Mic size={20} className="group-hover:animate-bounce" />
                        开始 3s 捕捉
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>

            {/* Disclaimer */}
            <div className="flex gap-3 p-4 rounded-2xl bg-white/5 border border-white/5 text-xs text-[#e0d8d0]/40 leading-relaxed">
              <Info size={16} className="shrink-0 text-[#ff4e00]" />
              <p>
                本软件仅供娱乐参考。AI 分析基于视觉风格和声音特征，不代表真实情况。请尊重每个人的隐私与多元性。
              </p>
            </div>
          </section>

          {/* Result Section */}
          <section className="space-y-6">
            <div className="min-h-[500px] rounded-3xl border border-white/10 bg-white/5 backdrop-blur-3xl overflow-hidden flex flex-col">
              <div className="p-6 border-bottom border-white/10 flex items-center justify-between bg-white/5">
                <h2 className="text-lg font-medium flex items-center gap-2">
                  <Sparkles size={18} className="text-[#ff4e00]" />
                  分析报告
                </h2>
                {isAnalyzing && (
                  <div className="flex items-center gap-2 text-xs text-[#ff4e00] font-bold animate-pulse">
                    <RefreshCw size={12} className="animate-spin" />
                    AI 深度解析中...
                  </div>
                )}
              </div>

              <div className="flex-1 p-8 overflow-y-auto custom-scrollbar">
                <AnimatePresence mode="wait">
                  {error ? (
                    <motion.div 
                      initial={{ opacity: 0 }} animate={{ opacity: 1 }}
                      className="flex flex-col items-center justify-center h-full text-center space-y-4"
                    >
                      <AlertCircle size={48} className="text-red-500/50" />
                      <p className="text-red-400">{error}</p>
                    </motion.div>
                  ) : isAnalyzing ? (
                    <motion.div 
                      initial={{ opacity: 0 }} animate={{ opacity: 1 }}
                      className="space-y-8"
                    >
                      {[1, 2, 3, 4].map(i => (
                        <div key={i} className="space-y-3">
                          <div className="h-4 w-1/4 bg-white/10 rounded-full animate-pulse" />
                          <div className="h-20 w-full bg-white/5 rounded-2xl animate-pulse" />
                        </div>
                      ))}
                    </motion.div>
                  ) : analysisResult ? (
                    <motion.div 
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      className="prose prose-invert prose-orange max-w-none"
                    >
                      <div className="markdown-body">
                        <Markdown>{analysisResult}</Markdown>
                      </div>
                    </motion.div>
                  ) : (
                    <div className="flex flex-col items-center justify-center h-full text-center space-y-4 opacity-20">
                      <Sparkles size={64} />
                      <p className="text-sm tracking-widest uppercase">等待数据输入</p>
                    </div>
                  )}
                </AnimatePresence>
              </div>
            </div>
          </section>
        </div>
      </main>

      <canvas ref={canvasRef} className="hidden" />

      <style>{`
        .custom-scrollbar::-webkit-scrollbar {
          width: 4px;
        }
        .custom-scrollbar::-webkit-scrollbar-track {
          background: transparent;
        }
        .custom-scrollbar::-webkit-scrollbar-thumb {
          background: rgba(255, 255, 255, 0.1);
          border-radius: 10px;
        }
        .custom-scrollbar::-webkit-scrollbar-thumb:hover {
          background: rgba(255, 78, 0, 0.3);
        }
        
        .markdown-body h1, .markdown-body h2, .markdown-body h3 {
          font-family: 'Georgia', serif;
          font-style: italic;
          color: #ff4e00;
          margin-top: 1.5rem;
          margin-bottom: 1rem;
        }
        .markdown-body p {
          line-height: 1.8;
          color: rgba(224, 216, 208, 0.8);
          margin-bottom: 1rem;
        }
        .markdown-body strong {
          color: #fff;
        }
        .markdown-body ul {
          list-style-type: none;
          padding-left: 0;
        }
        .markdown-body li {
          margin-bottom: 0.5rem;
          padding-left: 1.5rem;
          position: relative;
        }
        .markdown-body li::before {
          content: '•';
          color: #ff4e00;
          position: absolute;
          left: 0;
        }
      `}</style>
    </div>
  );
}
