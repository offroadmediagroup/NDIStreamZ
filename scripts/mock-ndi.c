#include <stdio.h>
#include <stdint.h>
#include <stdbool.h>
#include <stdlib.h>
#include <unistd.h>
#include <time.h>
static long long nowtc(void){ struct timespec t; clock_gettime(CLOCK_REALTIME,&t); return (long long)t.tv_sec*10000000LL + t.tv_nsec/100; }
typedef struct { const char* p_ndi_name; const char* p_groups; bool clock_video; bool clock_audio; } NDIlib_send_create_t;
typedef struct { int xres, yres; int FourCC; int frame_rate_N, frame_rate_D; float par; int fft; int64_t timecode; uint8_t* p_data; int stride; const char* meta; int64_t ts; } V;
typedef struct { int sample_rate, no_channels, no_samples; int64_t timecode; float* p_data; int cs; const char* meta; int64_t ts; } A;
bool NDIlib_initialize(void){ return true; }
void NDIlib_destroy(void){}
const char* NDIlib_version(void){ return "mock 6.0"; }
void* NDIlib_send_create(const NDIlib_send_create_t* c){ printf("create %s clock=%d\n", c->p_ndi_name, c->clock_video); fflush(stdout); return malloc(1); }
void NDIlib_send_destroy(void* p){ free(p); printf("destroy\n"); fflush(stdout);}
void NDIlib_send_send_video_v2(void* p, const V* v){ usleep((useconds_t)(1000000.0 * v->frame_rate_D / v->frame_rate_N)); printf("video now=%lld %dx%d fourcc=%x fps=%d/%d tc=%lld stride=%d px0=%u,%u,%u,%u mid=%u,%u,%u last=%u\n", nowtc(), v->xres, v->yres, v->FourCC, v->frame_rate_N, v->frame_rate_D, (long long)v->timecode, v->stride, v->p_data[0], v->p_data[1], v->p_data[2], v->p_data[3], v->p_data[(v->yres/2*v->xres+v->xres/2)*4], v->p_data[(v->yres/2*v->xres+v->xres/2)*4+1], v->p_data[(v->yres/2*v->xres+v->xres/2)*4+2], v->p_data[v->stride*v->yres-1]); fflush(stdout);}
void NDIlib_send_send_audio_v2(void* p, const A* a){ printf("audio now=%lld tc=%lld sr=%d ch=%d n=%d cs=%d s0=%f s_ch1_0=%f\n", nowtc(),(long long)a->timecode,a->sample_rate,a->no_channels,a->no_samples,a->cs,a->p_data[a->no_samples/2],a->p_data[a->no_samples+a->no_samples/2]); fflush(stdout);}
int NDIlib_send_get_no_connections(void* p, uint32_t t){ return 2; }
