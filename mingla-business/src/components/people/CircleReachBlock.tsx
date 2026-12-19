import React from "react";
import { Animated, StyleSheet, Text, View } from "react-native";
import { formatExactFollowers } from "@mingla/offering-rendering/followerCount";
import { space, color, type } from "../../constants/designSystem";
import { capturePeople } from "../../features/people/peopleAnalytics";
import type { useBrandCircleReach } from "../../hooks/marketing/useBrandCircleReach";
import { useBrandFollowersReach } from "../../hooks/marketing/useBrandFollowersReach";
import { useReducedMotionNative } from "../../hooks/useReducedMotionNative";
import type { BrandCircleMember, BrandCircleRing } from "../../types/brandCircleReach";
import { formatCount } from "../../utils/currency";
import { Avatar } from "../ui/Avatar";
import { Button } from "../ui/Button";
import { Skeleton } from "../ui/Skeleton";
import { PeopleBlock } from "./PeoplePrimitives";

export const CIRCLE_PREVIEW_LIMIT=3;
type CircleQuery=ReturnType<typeof useBrandCircleReach>;
type CircleReachBlockProps={ring:BrandCircleRing;query:CircleQuery;width:number;onSeeAll:()=>void;openerRef?:React.Ref<React.ElementRef<typeof Button>>;brandId?:string|null};
// #4962 — the same words as the "Who gets this?" sheet.
const label=(ring:BrandCircleRing)=>ring==="follower"?"Followers":"Friends of your followers";
const count=(n:number)=>`${n} ${n===1?"person":"people"}`;
export function CirclePersonRow({member,last=false}:{member:BrandCircleMember;last?:boolean}):React.ReactElement{return <View accessible accessibilityRole="text" accessibilityLabel={`${member.displayName}. ${member.reasonLabel}`} style={[styles.row,!last&&styles.divider]}><Avatar name={member.displayName} size="row" photo={member.avatarUrl??undefined} accessibilityLabel=" "/><View style={styles.copy}><Text maxFontSizeMultiplier={2} style={styles.name}>{member.displayName}</Text><Text maxFontSizeMultiplier={2} style={styles.reason}>{member.reasonLabel}</Text></View></View>}
export function CircleReachLoading():React.ReactElement{return <View accessibilityLiveRegion="polite" style={styles.loading}><Text style={styles.status}>Checking current reach…</Text>{[0,1,2].map((row)=><View key={row} style={styles.row}><Skeleton width={40} height={40} radius="full"/><View style={styles.copy}><Skeleton width="48%" height={16}/><Skeleton width="68%" height={12}/></View></View>)}</View>}
type FollowersReachQuery=ReturnType<typeof useBrandFollowersReach>;
// #4962 — the Followers header and footer, from one server owner (biz_brand_followers_reach_v1):
// everyone who follows, how many get a Blast, and how many of those are already in the Book
// (the list below shows only the others).
export function followerReachHeader(followers:number,reachable:number):string{return `${formatExactFollowers(followers)} · ${formatCount(reachable)} get your Blasts`}
export function followerInBookFooter(inBook:number):string|null{return inBook>0?`${formatCount(inBook)} more ${inBook===1?"is":"are"} already in your Book.`:null}
function CircleReachBlockView({ring,query,width,onSeeAll,openerRef,reach}:{ring:BrandCircleRing;query:CircleQuery;width:number;onSeeAll:()=>void;openerRef?:React.Ref<React.ElementRef<typeof Button>>;reach?:FollowersReachQuery}):React.ReactElement{
  const [retrying,setRetrying]=React.useState(false),reduceMotion=useReducedMotionNative();
  const title=label(ring),availability=query.safeAvailability?.[ring==="follower"?"followers":"extended"],ringCount=query.counts?.[ring==="follower"?"followers":"extended"]??null;
  const rows=query.rows.filter((row)=>row.ring===ring).slice(0,CIRCLE_PREVIEW_LIMIT),ready=availability?.state==="ready"&&query.hasCurrentTruth;
  const fade=React.useRef(new Animated.Value(reduceMotion?1:0)).current;React.useEffect(()=>{if(!ready){fade.setValue(0);return}if(reduceMotion){fade.setValue(1);return}fade.setValue(0);Animated.timing(fade,{toValue:1,duration:200,useNativeDriver:true}).start()},[fade,ready,reduceMotion]);
  React.useEffect(()=>{if(ready)capturePeople("people_circle_block_viewed",{surface:"page",circleRing:ring,dependencyState:ringCount===0?"empty":query.currentPage?.state==="partial"?"partial":"ready"})},[query.currentPage?.state,ready,ring,ringCount]);
  const retry=async():Promise<void>=>{if(retrying)return;capturePeople("people_circle_retry_selected",{surface:"page",circleRing:ring,dependencyState:"unavailable"});setRetrying(true);try{await Promise.all([query.refetch(),reach?.refetch()])}finally{setRetrying(false)}};
  const loading=!retrying&&["loading","refreshing","cursorRefreshing"].includes(query.kind);
  const offline=query.kind==="offlineUnavailable";
  const gated=ring==="extended"&&availability?.reason==="controls_not_live";
  const unavailable=retrying||!ready&&!loading;
  const reachData=ring==="follower"?reach?.data:undefined;
  const summaryCount=ready&&ringCount!==null
    ? ring==="follower"
      ? reachData!==undefined&&reachData.reachable!==null
        ? followerReachHeader(reachData.followers,reachData.reachable)
        : undefined
      : count(ringCount)
    : undefined;
  const inBookLine=ready&&reachData?.inBook!==null&&reachData?.inBook!==undefined?followerInBookFooter(reachData.inBook):null;
  // No silent failure: when the follower numbers can't be read, say so and offer a retry.
  const reachFailed=ready&&ring==="follower"&&reach?.isError===true&&reachData===undefined;
  const reachFooter=inBookLine!==null
    ? <Text maxFontSizeMultiplier={2} style={styles.reason} testID="people-circle-follower-in-book">{inBookLine}</Text>
    : reachFailed
      ? <View style={styles.reachError}><Text maxFontSizeMultiplier={2} accessibilityLiveRegion="polite" style={styles.reason}>Couldn’t count who gets your Blasts.</Text><Button label="Try again" variant="secondary" onPress={()=>{void reach?.refetch()}}/></View>
      : null;
  return <PeopleBlock title={title} caption={ring==="follower"?"People who follow your brand.":"Their friends and people they go out with."} count={summaryCount} icon={ring==="follower"?"users":"branch"} testID={`people-circle-${ring}-block`}>
    {loading?<CircleReachLoading/>:ready&&ringCount===0?<View style={[styles.empty,width>0&&width<352&&styles.centered]}><Text style={styles.status}>{ring==="follower"?"No followers to show yet.":"No friends of your followers to show yet."}</Text><Text style={styles.reason}>{ring==="follower"?"When eligible people follow your brand, they’ll appear here.":"This grows as more people follow you."}</Text>{reachFooter}</View>:ready?<Animated.View style={{opacity:fade}}>{rows.map((member,index)=><CirclePersonRow key={member.memberId} member={member} last={index===rows.length-1}/>)}{reachFooter}{ringCount!==null&&ringCount>CIRCLE_PREVIEW_LIMIT?<Button ref={openerRef} label="See all" accessibilityLabel={`See all ${title}`} trailingIcon="chevR" variant="secondary" fullWidth onPress={onSeeAll}/>:null}</Animated.View>:unavailable?<View style={[styles.empty,width>0&&width<352&&styles.centered]}><Text accessibilityLiveRegion="polite" style={styles.status}>{offline?"You’re offline. Connect to check current reach.":gated?"Friends of your followers isn’t available yet.":"Reach is temporarily unavailable."}</Text>{!offline&&!gated?<Text style={styles.reason}>Couldn’t count these people right now.</Text>:null}{!offline&&!gated?<Button label="Try again" variant="secondary" loading={retrying} disabled={retrying} onPress={retry}/>:null}</View>:null}
  </PeopleBlock>;
}
function FollowerCircleReachBlock(props:CircleReachBlockProps):React.ReactElement{
  const reach=useBrandFollowersReach(props.brandId??null);
  return <CircleReachBlockView {...props} reach={reach}/>;
}
export function CircleReachBlock(props:CircleReachBlockProps):React.ReactElement{
  return props.ring==="follower"?<FollowerCircleReachBlock {...props}/>:<CircleReachBlockView {...props}/>;
}
const styles=StyleSheet.create({row:{minHeight:64,flexDirection:"row",alignItems:"center",gap:space[2],paddingVertical:10},divider:{borderBottomWidth:StyleSheet.hairlineWidth,borderBottomColor:color.line},copy:{flex:1,minWidth:0,gap:space[1]},name:{...type.body,fontWeight:"600",color:color.text1},reason:{...type.small,color:color.text2},status:{...type.caption,fontWeight:"600",color:color.text2},loading:{gap:space[1]},empty:{minHeight:96,justifyContent:"center",alignItems:"flex-start",gap:space[1]},centered:{alignItems:"center"},reachError:{gap:space[1],paddingTop:space[1]}});
